import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  discoverShop, classifyCategory, detectLang, parseSize, parsePrice, unitPrice,
  describeProduct, cleanProductName, productKey, shopPrefix, treeFromWooCategories, nameTree,
} from '../lib/catalog/index.mjs';

const fx = (f) => readFileSync(fileURLToPath(new URL(`./fixtures/${f}`, import.meta.url)), 'utf8');
const flat = (nodes) => { const out = []; const w = (l) => { for (const n of l) { out.push(n); w(n.children); } }; w(nodes); return out; };
const byLabel = (nodes, label) => flat(nodes).find((n) => n.label === label);

// ---------------------------------------------------------------- Grand View (Shopify, 3 levels)
const gv = discoverShop(fx('grandview-home.html'), 'https://grandviewofficiel.example/', {
  collections: JSON.parse(fx('grandview-collections.json')).collections,
});

test('GV: shop identity', () => {
  assert.equal(gv.siteName, 'Grand View');
  assert.equal(gv.prefix, 'GV');
  assert.equal(gv.lang, 'fr');
});

test('GV: picks the full desktop menu, not the drawer or footer', () => {
  assert.deepEqual(gv.nodes.slice(0, 3).map((n) => n.label), ['PRODUITS CBD', 'PRODUITS DELTA-9 THC', 'ACCESSOIRES FUMEURS']);
  assert.equal(byLabel(gv.nodes, 'PRODUITS CBD').children.length, 7, 'the "TOUS NOS PRODUITS" child repeats the parent and is dropped');
});

test('GV: names in English with the French word in brackets', () => {
  assert.equal(byLabel(gv.nodes, 'WEED (Δ-9 THC)').name, 'GV Flower Δ-9 (fleurs)');
  assert.equal(byLabel(gv.nodes, 'WEED (CBD)').name, 'GV Flower CBD (fleurs)');
  assert.equal(byLabel(gv.nodes, 'RÉSINES (CBD)').name, 'GV Hash CBD (résines)');
  assert.equal(byLabel(gv.nodes, 'ALIMENTATIONS (Δ-9 THC)').name, 'GV Edibles Δ-9 (alimentation)');
  assert.equal(byLabel(gv.nodes, 'Feuilles à rouler').name, 'GV Rolling papers (feuilles à rouler)');
});

test('GV: unique shortcuts, also when two pages are the same kind', () => {
  const urls = flat(gv.nodes).filter((n) => n.url);
  assert.equal(new Set(urls.map((n) => n.shortcut)).size, urls.length);
  assert.equal(byLabel(gv.nodes, 'Briquets originaux').name, 'GV Lighters · Briquets Originaux'.replace('Originaux', 'originaux'));
  assert.equal(byLabel(gv.nodes, 'Clipper collections').name, 'GV Lighters · Clipper collections');
});

test('GV: external apps, home and legal pages are not categories', () => {
  const urls = flat(gv.nodes).map((n) => n.url).filter(Boolean);
  assert.ok(urls.every((u) => u.startsWith('https://grandviewofficiel.example/collections/')), urls.join('\n'));
});

test('GV: group headers without a page of their own keep the shop words', () => {
  const g = byLabel(gv.nodes, 'Feuilles - blunts - filtres - autres');
  assert.equal(g.url, null);
  assert.equal(g.children.length, 5);
});

test('GV: collections.json adds counts and the collections the menu forgot', () => {
  assert.equal(byLabel(gv.nodes, 'WEED (Δ-9 THC)').count, 41);
  const extra = gv.nodes.find((n) => n.id === 'not-in-menu');
  assert.deepEqual(extra.children.map((c) => c.label), ['Vaporisateurs'], 'empty and frontpage collections are skipped');
});

test('GV: ticking a parent and its children watches the parent once', () => {
  const parent = byLabel(gv.nodes, 'PRODUITS DELTA-9 THC');
  const child = byLabel(gv.nodes, 'WEED (Δ-9 THC)');
  const hash = byLabel(gv.nodes, 'RÉSINES (CBD)');
  const { watches, covered } = gv.plan([parent.id, child.id, hash.id]);
  assert.deepEqual(watches.map((w) => w.name), ['GV Hash CBD (résines)', 'GV All products Δ-9 (tous les produits)']);
  assert.equal(covered[0].name, 'GV Flower Δ-9 (fleurs)');
  const sep = gv.plan([parent.id, child.id], { separate: true });
  assert.equal(sep.watches.length, 2);
});

// ---------------------------------------------------------------- Lime Grove (flat menu, .html pages)
const lg = discoverShop(fx('limegrove-home.html'), 'https://www.limegrove.example/');

test('LG: flat menu, info pages dropped, www kept', () => {
  assert.equal(lg.prefix, 'LG');
  assert.deepEqual(lg.nodes.map((n) => n.name), [
    'LG Flower & Hash THCA (fleurs & résines)',
    'LG Hash THCA (résines)',
    'LG Vapes & carts THCA (cartouches & vapes)',
    'LG Pre-rolls THCA (pré-roulés)',
    'LG Packs THCA',
    'LG Flower CBD (fleurs)',
    'LG Concentrates THCA (concentrés)',
  ]);
  assert.ok(lg.nodes.every((n) => n.url.startsWith('https://www.limegrove.example/')));
});

// ---------------------------------------------------------------- German + WooCommerce
test('DE: German categories and a Woo category tree', () => {
  const woo = treeFromWooCategories([
    { id: 1, name: 'Blüten', parent: 0, permalink: 'https://alpen.example.at/kategorie/blueten/', count: 12 },
    { id: 2, name: 'Indoor Blüten', parent: 1, permalink: 'https://alpen.example.at/kategorie/blueten/indoor/', count: 7 },
    { id: 3, name: 'Haschisch &amp; Harz', parent: 0, permalink: 'https://alpen.example.at/kategorie/haschisch/', count: 5 },
    { id: 4, name: 'Öle', parent: 0, permalink: 'https://alpen.example.at/kategorie/oele/', count: 3 },
    { id: 5, name: 'Leer', parent: 0, permalink: 'https://alpen.example.at/kategorie/leer/', count: 0 },
  ], 'https://alpen.example.at/');
  nameTree(woo, { prefix: 'HA', lang: 'de' });
  const names = flat(woo).map((n) => n.name);
  assert.deepEqual(names, ['HA Flower (Blüten)', 'HA Flower · Indoor Blüten', 'HA Hash (Haschisch)', 'HA Oils (Öle)']);
  assert.equal(detectLang('', 'https://alpen.example.at'), 'de');
});

test('categories in three languages', () => {
  const k = (l, u = '') => classifyCategory(l, u).key;
  assert.equal(k('Fleurs CBD'), 'flower');
  assert.equal(k('Blüten'), 'flower');
  assert.equal(k('Flowers'), 'flower');
  assert.equal(k('Résines'), 'hash');
  assert.equal(k('Haschisch'), 'hash');
  assert.equal(k('Vorgedrehte Joints'), 'preroll');
  assert.equal(k('Small Buds'), 'small-bud');
  assert.equal(k('Kartuschen'), 'vape');
  assert.equal(k('Konzentrate'), 'concentrate');
  assert.equal(k('CBD', 'https://www.limegrove.example/fleurs-cbd-premium-usa.html'), 'flower', 'slug fills in a vague label');
  assert.equal(classifyCategory('QUI SOMMES NOUS ?', 'https://x.fr/qui-sommes-nous.html').info, true);
});

// ---------------------------------------------------------------- products, grades, sizes
test('product names, grades, formats, cannabinoids', () => {
  const gelato = describeProduct({ name: 'GÉLATO 41 (Δ-9 THC)', url: 'https://grandviewofficiel.example/products/californienne-gelato-41-delta9-thc' });
  assert.equal(gelato.name, 'Gélato 41');
  assert.equal(gelato.cannabinoid, 'Δ-9');
  const sb = describeProduct({ name: 'S.B. TONIC KUSH (CBD)', url: 'https://grandviewofficiel.example/products/small-bud-tonic-kush-cbd' });
  assert.equal(sb.name, 'Tonic Kush');
  assert.equal(sb.format, 'Small Bud');
  assert.equal(sb.cannabinoid, 'CBD');
  const rr = describeProduct({ name: 'Rainbow Runtz AAAA+ · Small Bud THCA', url: 'https://www.limegrove.example/fleurs-thca/small-bud-rainbow-runtz-thca-aaaa.html' });
  assert.equal(rr.name, 'Rainbow Runtz');
  assert.equal(rr.grade, 'AAAA+');
  const bb = describeProduct({ name: 'Black Banana', url: 'https://www.limegrove.example/fleurs-thca/black-banana-top-shelf-thca-france.html' });
  assert.equal(bb.grade, 'Top Shelf', 'grade read from the URL when the name has none');
});

test('stable product key survives renames and spelling', () => {
  assert.equal(productKey('GÉLATO 41 (Δ-9 THC)'), productKey('Gelato 41 (Delta-9 THC)'));
  assert.notEqual(productKey('Gelato 41 (CBD)'), productKey('Gelato 41 (Δ-9 THC)'), 'CBD and Δ-9 versions are different products');
  assert.equal(cleanProductName('Candy Runtz Top Shelf Blüten 5 Gramm'), 'Candy Runtz');
});

test('sizes in every notation', () => {
  const g = (s) => parseSize(s)?.grams;
  assert.equal(g('3,5 g'), 3.5);
  assert.equal(g('3.5g'), 3.5);
  assert.equal(g('10gr'), 10);
  assert.equal(g('10 grammes'), 10);
  assert.equal(g('5 Gramm'), 5);
  assert.equal(g('50 G'), 50);
  assert.equal(g('1/8 oz'), 3.54);
  assert.equal(parseSize('1 ml').ml, 1);
  assert.equal(parseSize('3 pièces').pieces, 3);
  assert.equal(parseSize('5 Stück').pieces, 5);
  assert.equal(parseSize('Taille unique'), null);
});

test('prices and €/g', () => {
  assert.deepEqual(parsePrice('À partir de 8,00 €'), { amount: 8, currency: 'EUR', from: true });
  assert.equal(parsePrice('ab 10,00 €').from, true);
  assert.equal(parsePrice('1.234,50 €').amount, 1234.5);
  assert.deepEqual(unitPrice(400, parseSize('50 g')), { value: 8, unit: 'g' });
  const lambo = describeProduct({
    name: 'Lambo Hash THCA USA', url: 'https://www.limegrove.example/fleurs-thca/lambo-hash-thca-usa.html',
    variants: [{ label: '5 g', price: '105,00 €' }, { label: '50 g', price: '400,00 €' }, { label: '100 g', price: '700 €', soldOut: true }],
  });
  assert.equal(lambo.fromPrice, 105);
  assert.deepEqual(lambo.bestPerGram, { label: '50 g', value: 8 }, 'sold-out sizes do not count');
});

test('shop prefixes', () => {
  assert.equal(shopPrefix('Grand View'), 'GV');
  assert.equal(shopPrefix('Lime-grove'), 'LG');
  assert.equal(shopPrefix('GRAND VIEW / BOUTIQUE OFFICIEL'), 'GV');
  assert.equal(shopPrefix('Hanfladen'), 'HA');
});

// ---------------------------------------------------------------- cases from the live dashboard
test('Dune-Lab: slug sizes, potency suffix, AAAA+++ and Infused', () => {
  assert.equal(parseSize('3-5g-1-8oz').grams, 3.5);
  assert.equal(parseSize('14g-1-2oz').grams, 14);
  assert.equal(parseSize('28g-1oz').grams, 28);
  assert.equal(parseSize('1-8oz').grams, 3.54);
  const bc = describeProduct({ name: 'THCA Flower Black Cherry – 15% Infused, Grade AAAA+++', url: 'https://www.dune-lab.example/en/product/thca-flower-black-cherry' });
  assert.equal(bc.name, 'Black Cherry');
  assert.equal(bc.grade, 'AAAA+++');
  assert.equal(bc.process, 'Infused');
  assert.equal(bc.cannabinoid, 'THCA');
  const g41 = describeProduct({ name: 'THCA Flower Gelato 41 – 23.87% Natural Exotik, Grade AAAA', url: '' });
  assert.equal(g41.name, 'Gelato 41');
  assert.equal(g41.grade, 'AAAA', 'not AAAA+ as the old facet code showed');
  assert.equal(g41.process, 'Natural');
});

test('Lime Grove: spaced thousands', () => {
  assert.equal(parsePrice('1 000,00 €').amount, 1000);
  assert.equal(parsePrice('1 000,00 €').amount, 1000);
});

// ---- 1.38.2: banner buttons, slogans as names, two-language shops, crawled trees
import * as C2 from '../lib/catalog/index.mjs';
import * as Sites2 from '../lib/sites.mjs';

test('a banner button never names a category; the menu word wins for the same page', () => {
  assert.equal(C2.isCallToAction("J'en profite →"), true);
  assert.equal(C2.isCallToAction('Voir les Small Bud →'), true);
  assert.equal(C2.isCallToAction('FLEURS RESINE THCA'), false);
  assert.equal(C2.betterLabel("J'en profite →", 'FLEURS RESINE THCA'), 'FLEURS RESINE THCA');
  const html = `<ul><li><a href="/achat-thca-fleurs-thca.html">J'en profite →</a></li><li><a href="/hash.html">Hash</a></li><li><a href="/achat-thca-fleurs-thca.html">Fleurs THCA</a></li></ul>`;
  const shop = C2.discoverShop(html, 'https://limegrove.example/');
  const fl = shop.nodes.find((n) => /fleurs/.test(n.url));
  assert.equal(fl.label, 'Fleurs THCA');
  assert.match(fl.name, /^LE?G? ?Flower|^L\w* Flower/);
});

test('a slogan in og:site_name loses to the domain', () => {
  assert.equal(C2.siteNameOf('<meta property="og:site_name" content="Local Trade">', 'https://dune-lab.example/'), 'Dune Lab');
  assert.equal(C2.shopPrefix(C2.siteNameOf('<meta property="og:site_name" content="Local Trade">', 'https://dune-lab.example/')), 'DL');
  assert.equal(C2.siteNameOf('<meta property="og:site_name" content="Lime-grove">', 'https://www.limegrove.example/'), 'Lime-grove');
});

test('French and /en/ categories are tagged, named in their own language, and get distinct shortcuts', () => {
  const cats = [
    { id: 1, name: 'Fleurs', parent: 0, permalink: 'https://dune-lab.example/categorie-produit/fleurs/', count: 18 },
    { id: 2, name: 'Flowers', parent: 0, permalink: 'https://dune-lab.example/en/product-category/flowers/', count: 18 },
  ];
  const shop = C2.discoverShop('<html lang="fr">', 'https://dune-lab.example/', { wooCategories: cats });
  assert.deepEqual(shop.langs.sort(), ['en', 'fr']);
  const fr = shop.nodes.find((n) => n.lang === 'fr'); const en = shop.nodes.find((n) => n.lang === 'en');
  assert.equal(fr.name, 'DL Flower (fleurs)');
  assert.equal(en.name, 'DL Flower');
  assert.equal(fr.shortcut, 'dlfl');
  assert.equal(en.shortcut, 'dlflen');
});

test('a crawled tree gets bot names and drops button labels', async () => {
  const crawl = { pages: 3, tree: { children: [
    { name: "J'en profite →", url: 'https://limegrove.example/achat-thca-fleurs-thca.html', items: 14, children: [] },
    { name: 'Hash', url: 'https://limegrove.example/hash-thca-france.html', items: 6, children: [] },
  ] } };
  const shop = await Sites2.shopFromCrawl(crawl, 'https://limegrove.example/');
  assert.equal(shop.siteName, 'Limegrove');
  assert.ok(shop.nodes.every((n) => /^LE /.test(n.name) || /^L/.test(n.name)));
  assert.ok(!shop.nodes.some((n) => /profite/i.test(n.name)));
});
