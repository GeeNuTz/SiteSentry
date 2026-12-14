// Engine regression tests: every bug fixed in 1.35 has a test here. Zero dependencies.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DIR = mkdtempSync(join(tmpdir(), 'sites-'));
process.env.SITES_DATA_DIR = DIR;                       // backoff.json goes here, not into the repo
const Sites = await import('../lib/sites.mjs');

// ---------------------------------------------------------------- a fake shop
const routes = new Map();
globalThis.fetch = async (url) => {
  const hit = routes.get(String(url).replace(/[?&]page=1\b/, ''));
  const h = typeof hit === 'function' ? hit(url) : hit;
  if (!h) return new Response('not found', { status: 404 });
  return new Response(typeof h.body === 'string' ? h.body : JSON.stringify(h.body), { status: h.status || 200, headers: h.headers || {} });
};
const shopify = (handle, products) => routes.set(`https://shop.test/collections/${handle}/products.json?limit=250`, { body: { products } });
const product = (title, handle, variants) => ({ title, handle, variants: variants.map(([t, price, available = true]) => ({ title: t, price, available })) });
const newSite = (over = {}) => ({ id: 's1', url: 'https://shop.test/collections/weed', name: 'T', deep: false, products: [], intervalMinutes: 300, enabled: true, ...over });

// ---------------------------------------------------------------- facets
test('a shelf-pinned site counts, diffs and stores only its shelf', async () => {
  shopify('weed', [
    product('Gelato Top Shelf', 'gelato-top-shelf', [['3.5g', '30']]),
    product('Runtz Small Bud', 'runtz-small-bud', [['10g', '50']]),
  ]);
  const site = newSite({ facet: 'Top Shelf' });
  const r = await Sites.checkSite(site);
  assert.equal(r.count, 1, 'was 0 in 1.34: the filter read a field the fresh items never had');
  assert.deepEqual(site.products.map((p) => p.name), ['Gelato Top Shelf']);
});

test('old French facet names still match', async () => {
  shopify('weed', [product('Purple Hybride', 'purple-hybrid', [['1g', '10']])]);
  const site = newSite({ facet: 'Hybride' });
  assert.equal((await Sites.checkSite(site)).count, 1);
});

// ---------------------------------------------------------------- sizes and stock from the JSON
test('Shopify sizes and stock are kept, and stock moves alert', async () => {
  shopify('weed', [product('Gelato', 'gelato', [['3.5g', '30', false], ['10g', '80', false]])]);
  const site = newSite();
  await Sites.checkSite(site);
  assert.equal(site.products[0].stock, 'out');
  assert.equal(site.products[0].variants.length, 2, 'the JSON ladder is stored, not the old one');

  shopify('weed', [product('Gelato', 'gelato', [['3.5g', '30', true], ['10g', '80', false]])]);
  const r = await Sites.checkSite(site);
  assert.equal(r.changed, true);
  assert.equal(r.diff.backInStock[0].name, 'Gelato');
  assert.match(Sites.changeMessage(site, r), /back in stock/);
});

// ---------------------------------------------------------------- half a page is not a mass removal
test('a sudden drop is re-checked before anything is reported gone', async () => {
  const many = Array.from({ length: 10 }, (_, i) => product(`P${i}`, `p${i}`, [['1g', '5']]));
  shopify('weed', many);
  const site = newSite();
  await Sites.checkSite(site);
  shopify('weed', many.slice(0, 3));
  const held = await Sites.checkSite(site);
  assert.equal(held.held, true);
  assert.equal(held.changed, false);
  assert.equal(site.products.length, 10, 'nothing thrown away yet');
  const confirmed = await Sites.checkSite(site);
  assert.equal(confirmed.diff.soldOut.filter((p) => p.unlisted).length, 7, 'still missing the second time: now it is real');
});

// ---------------------------------------------------------------- alerts
test('alerts escape shop text and link every product', async () => {
  shopify('weed', [product('A', 'a', [['1g', '5']])]);
  const site = newSite({ name: 'Shop <&>' });
  await Sites.checkSite(site);
  shopify('weed', [product('A', 'a', [['1g', '5']]), product('Runtz <3 & co', 'runtz', [['1g', '9']])]);
  const msg = Sites.changeMessage(site, await Sites.checkSite(site));
  assert.match(msg, /Shop &lt;&amp;&gt;/);
  assert.match(msg, /Runtz &lt;3 &amp; Co|Runtz &lt;3 &amp; co/);
  assert.match(msg, /href="https:\/\/shop\.test\/products\/runtz"/, 'new items link to their page (the URL was dropped by the diff before)');
});

// ---------------------------------------------------------------- the file on disk
test('a damaged sites.json is never replaced by an empty list', () => {
  const f = join(DIR, 'sites.json');
  Sites.saveSites(f, { sites: [{ id: 'a' }] });
  Sites.saveSites(f, { sites: [{ id: 'a' }, { id: 'b' }] });
  assert.ok(existsSync(`${f}.bak`));
  writeFileSync(f, '{"sites": [ {"id": "a"');            // power cut mid-write
  assert.deepEqual(Sites.loadSites(f).sites.map((x) => x.id), ['a'], 'falls back to the last good copy');
  writeFileSync(`${f}.bak`, 'garbage');
  assert.throws(() => Sites.loadSites(f), /unreadable/);
  assert.deepEqual(Sites.loadSites(join(DIR, 'missing.json')), { sites: [] }, 'a missing file is just empty');
});

test('a slow check does not undo edits made meanwhile', () => {
  const f = join(DIR, 'merge.json');
  Sites.saveSites(f, { sites: [{ id: 'a', name: 'Old', intervalMinutes: 300, products: [] }, { id: 'b', name: 'B' }] });
  const checked = { id: 'a', name: 'Old', intervalMinutes: 300, products: [{ name: 'x' }], lastChecked: 5 };
  // meanwhile the dashboard renamed "a", changed its interval and added "c"
  const live = Sites.loadSites(f);
  live.sites[0].name = 'New'; live.sites[0].intervalMinutes = 600; live.sites.push({ id: 'c' });
  Sites.saveSites(f, live);
  Sites.storeCheckedSite(f, checked);
  const after = JSON.parse(readFileSync(f, 'utf8'));
  assert.deepEqual(after.sites.map((x) => x.id), ['a', 'b', 'c']);
  assert.equal(after.sites[0].name, 'New');
  assert.equal(after.sites[0].intervalMinutes, 600);
  assert.equal(after.sites[0].products.length, 1, 'the check result is still stored');
  // a site deleted during its check is not brought back
  Sites.saveSites(f, { sites: [] });
  assert.equal(Sites.storeCheckedSite(f, checked), null);
});

// ---------------------------------------------------------------- WooCommerce
test('WooCommerce: the category, not the whole shop, with sizes from the API', async () => {
  const api = 'https://woo.test/en/wp-json/wc/store/v1';
  routes.set(`${api}/products/categories?per_page=100`, { body: [{ id: 7, slug: 'thca-flowers', permalink: 'https://woo.test/en/product-category/thca-flowers/' }] });
  routes.set(`${api}/products?per_page=100&category=7`, { body: [{
    id: 1, name: 'THCA Flower Gelato 41 &#8211; 23.87% Natural, Grade AAAA', permalink: 'https://woo.test/en/product/gelato-41/',
    prices: { price: '910', currency_minor_unit: 2 }, is_in_stock: true,
    attributes: [{ terms: [{ slug: '3-5g-1-8oz', name: '3.5g (1/8oz)' }, { slug: '28g-1oz', name: '28g (1oz)' }] }],
    variations: [{ id: 11, attributes: [{ value: '3-5g-1-8oz' }] }, { id: 12, attributes: [{ value: '28g-1oz' }] }],
  }] });
  routes.set(`${api}/products?type=variation&include=11,12&per_page=100`, { body: [
    { id: 11, prices: { price: '2263', currency_minor_unit: 2 }, is_in_stock: true },
    { id: 12, prices: { price: '14250', currency_minor_unit: 2 }, is_in_stock: false },
  ] });
  const site = newSite({ id: 'w', url: 'https://woo.test/en/product-category/thca-flowers/', deep: true });
  const r = await Sites.checkSite(site);
  assert.equal(r.via, 'woo-store');
  const p = site.products[0];
  assert.equal(p.name, 'THCA Flower Gelato 41 – 23.87% Natural, Grade AAAA');
  assert.deepEqual(p.variants, [
    { label: '3.5g (1/8oz)', price: '22,63 €', soldOut: false },
    { label: '28g (1oz)', price: '142,50 €', soldOut: true },
  ]);
  assert.ok(p.variantsAt, 'complete: no product page needs opening');
  assert.equal(Sites.wooCategorySlug('https://shop.fr/categorie-produit/fleurs/indoor/'), 'indoor');
});

// ---------------------------------------------------------------- shortcuts chosen by the scan
test('the scan shortcut is kept, and made unique when taken', () => {
  const data = { sites: [] };
  Sites.addSite(data, { url: 'https://g.test/collections/weed-thca', name: 'GV Flower Δ-9 (fleurs)', shortcut: 'gvflt' });
  Sites.addSite(data, { url: 'https://g.test/collections/other', name: 'GV Flower Δ-9 · Other', shortcut: 'gvflt' });
  assert.deepEqual(data.sites.map((x) => x.shortcut), ['gvflt', 'gvflt2']);
});

// ---------------------------------------------------------------- stock, the way people mean it
test('a product that disappears is "out of stock", and its return is "back in stock", not "new"', async () => {
  shopify('weed', [product('Purple Punch', 'purple-punch', [['1g', '10']]), product('Gelato', 'gelato', [['1g', '9']])]);
  const site = newSite();
  await Sites.checkSite(site);
  shopify('weed', [product('Gelato', 'gelato', [['1g', '9']])]);
  const gone = await Sites.checkSite(site);
  assert.equal(gone.diff.soldOut[0].name, 'Purple Punch');
  assert.equal(gone.diff.soldOut[0].unlisted, true);
  const msg = Sites.changeMessage(site, gone);
  assert.match(msg, /out of stock/);
  assert.match(msg, /no longer listed/);
  assert.doesNotMatch(msg, /gone/);
  shopify('weed', [product('Purple Punch', 'purple-punch', [['1g', '10']]), product('Gelato', 'gelato', [['1g', '9']])]);
  const back = await Sites.checkSite(site);
  assert.equal(back.diff.added.length, 0, 'not "new"');
  assert.equal(back.diff.backInStock[0].name, 'Purple Punch');
});

test('one size selling out is reported with the sizes still available', async () => {
  shopify('weed', [product('Purple Punch', 'purple-punch', [['3.5g', '30'], ['5g', '40'], ['10g', '70']])]);
  const site = newSite();
  await Sites.checkSite(site);
  shopify('weed', [product('Purple Punch', 'purple-punch', [['3.5g', '30'], ['5g', '40'], ['10g', '70', false]])]);
  const r = await Sites.checkSite(site);
  assert.deepEqual(r.diff.sizesOut, [{ name: 'Purple Punch', url: 'https://shop.test/products/purple-punch', sizes: ['10g'], remaining: ['3.5g', '5g'] }]);
  assert.match(Sites.changeMessage(site, r), /10g sold out · still: 3\.5g, 5g/);
  shopify('weed', [product('Purple Punch', 'purple-punch', [['3.5g', '30'], ['5g', '40'], ['10g', '70']])]);
  const back = await Sites.checkSite(site);
  assert.deepEqual(back.diff.sizesIn[0].sizes, ['10g']);
});

test('"only N left": WooCommerce numbers and product-page small print', async () => {
  const api = 'https://low.test/wp-json/wc/store/v1';
  routes.set(`${api}/products/categories?per_page=100`, { body: [{ id: 3, slug: 'fleurs', permalink: 'https://low.test/product-category/fleurs/' }] });
  const stockAt = (left) => routes.set(`${api}/products?per_page=100&category=3`, { body: [{
    id: 1, name: 'Purple Punch', permalink: 'https://low.test/product/purple-punch/', prices: { price: '1000', currency_minor_unit: 2 }, is_in_stock: true,
    attributes: [{ terms: [{ slug: '10g', name: '10g' }] }], variations: [{ id: 9, attributes: [{ value: '10g' }] }],
  }] }) && routes.set(`${api}/products?type=variation&include=9&per_page=100`, { body: [{ id: 9, prices: { price: '7000', currency_minor_unit: 2 }, is_in_stock: true, low_stock_remaining: left }] });
  stockAt(null);
  const site = newSite({ id: 'low', url: 'https://low.test/product-category/fleurs/' });
  await Sites.checkSite(site);
  stockAt(1);
  const r = await Sites.checkSite(site);
  assert.deepEqual(r.diff.lowStock, [{ name: 'Purple Punch', url: 'https://low.test/product/purple-punch/', size: '10g', left: 1 }]);
  assert.match(Sites.changeMessage(site, r), /low stock[\s\S]*10g — 1 left/);
  assert.equal((await Sites.checkSite(site)).changed, false, 'said once, not on every check');

  assert.equal(Sites.detectLeft('<p class="small">Plus que 1 en stock</p>'), 1);
  assert.equal(Sites.detectLeft('<span>Only 2 left!</span>'), 2);
  assert.equal(Sites.detectLeft('Nur noch 3 Stück auf Lager'), 3);
  assert.equal(Sites.detectLeft('Quedan 4 unidades'), 4);
  assert.equal(Sites.detectLeft('250 in stock'), null);
});

// ---------------------------------------------------------------- 1.38.5: polite to rate-limiting shops
test('after a block, one watch per shop goes per sweep; a normal answer lifts that', async () => {
  const host = 'gv.example.com';
  Sites.coolDown(host, 60);                          // blocked: one hour
  const later = Date.now() + 2 * 3600e3;             // two hours on: the block is over, the memory is not
  const data = { sites: [
    { id: 'a', url: `https://${host}/collections/weed`, enabled: true, intervalMinutes: 300, lastChecked: 0 },
    { id: 'b', url: `https://${host}/collections/hash`, enabled: true, intervalMinutes: 300, lastChecked: 0 },
    { id: 'c', url: 'https://other.example.com/x', enabled: true, intervalMinutes: 300, lastChecked: 0 },
  ] };
  assert.deepEqual(Sites.dueSites(data, Date.now()).map((s) => s.id), ['c'], 'nothing goes to GV during the block');
  assert.deepEqual(Sites.dueSites(data, later).map((s) => s.id), ['a', 'c'], 'GV Hash waits while GV Flower tests the water');
  assert.equal(Sites.recentlyBlocked(host, later), true);
  Sites.resetCooldown(host);
});

test('a 429 message names the time we will really ask again', async () => {
  routes.set('https://shop.test/collections/limited', () => ({ status: 429, body: 'slow down', headers: { 'retry-after': '60' } }));
  const site = newSite({ id: 'lim', url: 'https://shop.test/collections/limited' });
  const r = await Sites.checkSite(site).catch((e) => ({ error: e.message }));
  const msg = r.error || site.error || '';
  assert.ok(Sites.coolingDown('shop.test'), 'the host is cooling down');
  const until = new Date(Sites.coolingDown('shop.test')).toLocaleTimeString('en-GB', { timeZone: process.env.BOT_TZ || 'Europe/Vienna', hour: '2-digit', minute: '2-digit' });
  if (/HTTP 429/.test(msg)) assert.match(msg, new RegExp(until), 'message time = real cooldown');
  Sites.resetCooldown('shop.test');
});

test('a one-size product page is an answer: its stock is kept and it is not re-fetched', async () => {
  routes.set('https://shop.test/p/lambo-hash', { body: '<html><body><h1>Lambo Hash</h1><p class="price">105,00 €</p><p>En stock</p><button>Ajouter au panier</button></body></html>' });
  const card = (href, name, price) => `<figure class="product"><figcaption><a class="product-name" href="${href}">${name}</a> <span>${price}</span></figcaption></figure>`;
  routes.set('https://shop.test/hash', { body: `<html><body>${card('https://shop.test/p/lambo-hash', 'Lambo Hash', '105,00 €')}${card('https://shop.test/p/other', 'Other Hash', '10,00 €')}</body></html>` });
  routes.set('https://shop.test/p/other', { body: '<html><body><h1>Other</h1><p>Rupture de stock</p></body></html>' });
  const site = newSite({ id: 'one', url: 'https://shop.test/hash', deep: true });
  await Sites.checkSite(site, { perRun: 5 });
  const lambo = site.products.find((p) => /lambo/i.test(p.name));
  assert.ok(lambo, 'the listing was read');
  assert.ok(lambo.variantsAt, 'page read: stamped, so it waits the 6 h TTL instead of 10 min');
  assert.equal(lambo.variantsError, undefined);
  assert.equal(lambo.stock, 'in', 'stock read from the page is kept (was thrown away: ⚪ forever)');
  const other = site.products.find((p) => /other/i.test(p.name));
  assert.equal(other.stock, 'out');
});

// ---------------------------------------------------------------- 1.38.7: login-walled shops (ggas.shop)
test('a login wall is reported as such, and query-string categories survive the menu and the crawl', async () => {
  const wall = '<html><body><form class="woocommerce-form-login"><input name="username"><input type="password" name="password"></form></body></html>';
  routes.set('https://gate.test/', { body: wall });
  await assert.rejects(Sites.discoverShopTree('https://gate.test/'), (e) => e.code === 'LOGIN_REQUIRED');
  const { discoverShop } = await import('../lib/catalog/index.mjs');
  const menu = '<html lang="de"><body><nav><ul><li><a href="/?gg_category=flowers">Blüten</a></li><li><a href="/?gg_category=hash">Hash</a></li><li><a href="/?gg_category=extracts">Extrakte</a></li><li><a href="/mein-konto?gg_lang=en">EN</a></li></ul></nav></body></html>';
  const shop = discoverShop(menu, 'https://gate.test/');
  const urls = shop.nodes.map((n) => n.url);
  assert.ok(urls.includes('https://gate.test/?gg_category=flowers'), 'a category on "/" is not the home page');
  assert.ok(!urls.some((u) => /mein-konto/.test(u)), 'the account page is never a category');
});

// ---------------------------------------------------------------- 1.38.9: filter pills outside the menu (ggas.shop)
test('category filter pills outside the menu are found, under the "Shop" entry', async () => {
  const { discoverShop } = await import('../lib/catalog/index.mjs');
  const nav = '<header><nav><ul><li><a href="https://gate.test/#shop">Shop</a></li><li><a href="/mein-konto/">My account</a></li><li><a href="/custom-lab/">Custom Lab</a></li><li><a href="/customkitchen/">Customkitchen</a></li></ul></nav></header>';
  const names = (nodes) => nodes.flatMap((n) => [n, ...n.children]).filter((n) => n.url).map((n) => n.url);
  // 1. plain links in a div
  const pills = '<div class="gg-pills"><a class="pill active" href="https://gate.test/#shop">All products</a><a class="pill" href="https://gate.test/?gg_category=destillat#shop">Destillat</a><a class="pill" href="https://gate.test/?gg_category=extracts#shop"><span>Extracts</span></a><a class="pill" href="/?gg_category=flowers#shop">Flowers</a><a class="pill" href="?gg_category=hash#shop">Hash</a></div>';
  let shop = discoverShop(`<html lang="en"><body>${nav}${pills}</body></html>`, 'https://gate.test/');
  const group = shop.nodes.find((n) => n.label === 'Shop');
  assert.ok(group, 'the pills hang under the shop\'s own "Shop" entry');
  assert.deepEqual(group.children.map((c) => c.url), ['https://gate.test/?gg_category=destillat', 'https://gate.test/?gg_category=extracts', 'https://gate.test/?gg_category=flowers', 'https://gate.test/?gg_category=hash']);
  assert.ok(names(shop.nodes).includes('https://gate.test/custom-lab'), 'the menu entries stay');
  assert.ok(!names(shop.nodes).some((u) => /mein-konto/.test(u)));
  // 2. buttons with only a slug: the query key comes from a link on the page
  const buttons = '<a href="/?gg_category=vape">Vape</a><div class="f"><button data-category="all">All products</button><button data-category="flowers">Flowers</button><button data-category="hash">Hash</button></div>';
  shop = discoverShop(`<html><body>${nav}${buttons}</body></html>`, 'https://gate.test/');
  assert.deepEqual(names(shop.nodes).filter((u) => /gg_category/.test(u)).sort(), ['https://gate.test/?gg_category=flowers', 'https://gate.test/?gg_category=hash', 'https://gate.test/?gg_category=vape']);
  // 3. a <select name="gg_category">
  shop = discoverShop(`<html><body>${nav}<select name="gg_category"><option value="">All products</option><option value="flowers">Flowers</option><option value="hash">Hash</option></select></body></html>`, 'https://gate.test/');
  assert.deepEqual(names(shop.nodes).filter((u) => /gg_category/.test(u)), ['https://gate.test/?gg_category=flowers', 'https://gate.test/?gg_category=hash']);
  // one stray link is not a filter row
  shop = discoverShop(`<html><body>${nav}<p><a href="/?gg_category=flowers">see our flowers</a></p></body></html>`, 'https://gate.test/');
  assert.ok(!shop.nodes.some((n) => n.label === 'Shop'));
});

// ---------------------------------------------------------------- 1.38.8: removed sites are remembered
test('a removed site comes back with its products, id and sold-out memory when its page is added again', () => {
  const data = { sites: [] };
  Sites.addSite(data, { url: 'https://ggas.test/?gg_category=flowers', name: 'GerGas Flower', shortcut: 'gergf', auth: 'ggas', intervalMinutes: 300 });
  const site = data.sites[0];
  site.products = [{ name: 'Lemon Haze', price: '10,00 €', variants: [{ label: '1g', price: '10,00 €' }], variantsAt: 1 }];
  site.lastChecked = 12345; site.retired = { x: { at: Date.now() } };
  assert.equal(Sites.removeSite(data, site.id), true);
  assert.equal(data.sites.length, 0);
  assert.equal(Sites.removedSites(data).length, 1);
  Sites.addSite(data, { url: 'https://www.ggas.test/?gg_category=flowers', name: 'Flowers', shortcut: 'flow' });
  const back = data.sites[0];
  assert.equal(back.name, 'GerGas Flower', 'its own name wins over the scan label');
  assert.equal(back.shortcut, 'gergf', 'its own command wins over the scan suggestion');
  assert.equal(back.id, site.id, 'same id: /newitems history lines up');
  assert.equal(back.products.length, 1, 'products kept: the first check reports what changed while it was gone');
  assert.equal(back.lastChecked, 12345);
  assert.equal(back.auth, 'ggas', 'its login comes back too');
  assert.ok(back.restoredAt);
  assert.equal(Sites.removedSites(data).length, 0);
  Sites.removeSite(data, back.id);
  Sites.addSite(data, { url: 'https://ggas.test/?gg_category=flowers', name: 'GerGas Flower', fresh: true });
  assert.equal(data.sites[0].products.length, 0, 'fresh: starts over with a quiet baseline');
});
