// Category tree from a shop's own navigation menu, merged with platform data when available.
//
// Why the menu: it is the only place a shop states its hierarchy for humans
// ("PRODUITS CBD" > "WEED (CBD)"). URL paths lie (every Shopify collection sits flat under
// /collections/), and crawling guesses. The menu, merged with Shopify's collections.json or
// WooCommerce's category API for counts and anything the menu forgot, is exact.
import { cleanLabel, norm, rx, titleCase } from './text.mjs';
import { classifyCategory, categoryName, taxonomy } from './classify.mjs';

const SKIP_CONTENT = new Set(['script', 'style', 'svg', 'noscript', 'template', 'select', 'head']);
const BACK_WORDS = /^(back|retour|zuruck|zurück|close|fermer|schliessen|schließen|menu|menü)$/i;

// ---------------------------------------------------------------- 1. every nested list in the page

/** Every top-level <ul>/<ol> as a tree of { label, href, children }. Tolerant of broken HTML. */
export function parseLists(html) {
  const roots = [];
  const lists = [];     // open lists
  const lis = [];       // open <li>
  let anchor = null;
  let skip = 0;
  const re = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][a-zA-Z0-9-]*)\b((?:[^>"']|"[^"]*"|'[^']*')*)>|([^<]+)/g;
  let m;
  while ((m = re.exec(html))) {
    const [whole, close, rawTag, attrs = '', text] = m;
    if (whole.startsWith('<!--')) continue;
    if (text !== undefined) {
      if (skip || !lis.length) continue;
      const li = lis[lis.length - 1];
      const t = decode(text).replace(/\s+/g, ' ').trim();
      if (!t || li.sealed) continue;
      if (anchor && anchor.li === li) anchor.text += ` ${t}`;
      else li.texts.push(t);
      continue;
    }
    const tag = rawTag.toLowerCase();
    if (SKIP_CONTENT.has(tag)) {
      if (close) skip = Math.max(0, skip - 1);
      else if (!/\/\s*$/.test(attrs)) skip += 1;
      continue;
    }
    if (skip) continue;

    if (tag === 'ul' || tag === 'ol') {
      if (!close) {
        const owner = lis[lis.length - 1] || null;
        const list = { items: [] };
        if (owner) { owner.sealed = true; owner.lists.push(list); } else roots.push(list);
        lists.push(list);
      } else lists.pop();
    } else if (tag === 'li') {
      if (!close) {
        const node = { label: '', href: null, texts: [], lists: [], sealed: false };
        const list = lists[lists.length - 1];
        if (list) list.items.push(node);
        lis.push(node);
      } else if (lis.length) lis.pop();
    } else if (tag === 'a') {
      const li = lis[lis.length - 1];
      if (!close && li && !li.sealed) {
        const href = (attrs.match(/\bhref\s*=\s*["']([^"']*)["']/i) || [])[1] || null;
        anchor = { li, href: href ? decode(href) : null, text: '' };
      } else if (close && anchor) {
        const { li, href, text } = anchor;
        const t = text.replace(/\s+/g, ' ').trim();
        if (!li.href && href && !/^(#|javascript:|mailto:|tel:)/i.test(href)) { li.href = href; if (t) li.label = t; }
        else if (t) li.texts.push(t);
        anchor = null;
      }
    }
  }
  const finish = (n) => ({
    label: n.label || n.texts.find((t) => !BACK_WORDS.test(t)) || '',
    href: n.href,
    children: n.lists.flatMap((l) => l.items).map(finish),
  });
  return roots.map((r) => ({ label: '', href: null, children: r.items.map(finish) }));
}

function decode(s) {
  return String(s)
    .replace(/&amp;/g, '&').replace(/&#0?39;|&apos;/g, "'").replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}

// ---------------------------------------------------------------- labels and languages

// Banner buttons link to real categories with text that names nothing ("J'en profite →",
// "Shop now", "Voir les Small Bud →"). They must never become the name of a category.
const CTA = /^(j['’]en profite|je (le|la|les) veux|je prends|je d[ée]couvre|d[ée]couvrir|d[ée]couvrez|voir( plus| tout| tous| toutes)?|en savoir plus|lire|choisir|acheter|commander|profite[rz]?|shop( now)?|buy( now)?|order( now)?|see( all| more)?|view( all| more)?|learn more|read( more)?|discover|get it|jetzt( kaufen| entdecken| shoppen)?|mehr( erfahren)?|ansehen|entdecken|kaufen|zum shop|hier|ici|click here|cliquez ici)\b/i;
/** True for button text that only says "go there". */
export function isCallToAction(label) {
  const t = String(label || '').trim();
  if (!t) return true;
  if (/[→›»➜➔▶>]\s*$/.test(t)) return true;
  return CTA.test(t.replace(/^[^\p{L}]+/u, ''));
}
/** The better of two labels for the same page: a real name over a button, a category over prose. */
export function betterLabel(a, b, url = '') {
  if (!a) return b;
  if (!b) return a;
  const ctaA = isCallToAction(a); const ctaB = isCallToAction(b);
  if (ctaA !== ctaB) return ctaA ? b : a;
  const catA = !!classifyCategory(a, url).key; const catB = !!classifyCategory(b, url).key;
  if (catA !== catB) return catA ? a : b;
  return a.length <= b.length ? a : b;                      // the menu's short word over a sentence
}
/** A readable name from a URL when every label was a button: /achat-thca-fleurs-thca.html → "Achat Thca Fleurs Thca". */
export function labelFromUrl(url) {
  try {
    const seg = new URL(url).pathname.split('/').filter(Boolean).pop() || '';
    return titleCase(decodeURIComponent(seg).replace(/\.(html?|php)$/i, '').replace(/[-_]+/g, ' ').trim());
  } catch { return ''; }
}

const LANG_SEG = /^(en|fr|de|es|it|nl|pt)(?:[-_][a-z]{2})?$/i;
/** The language a URL is written in when the shop says so: /en/…, ?lang=en, en.shop.com. */
export function urlLang(url) {
  try {
    const u = new URL(url);
    const q = u.searchParams.get('lang') || u.searchParams.get('lng') || u.searchParams.get('wpml-lang');
    if (q && LANG_SEG.test(q)) return q.slice(0, 2).toLowerCase();
    const first = u.pathname.split('/').filter(Boolean)[0] || '';
    if (LANG_SEG.test(first)) return first.slice(0, 2).toLowerCase();
    const sub = u.hostname.split('.')[0];
    if (/^(en|fr|de)$/i.test(sub)) return sub.toLowerCase();
  } catch { /* not a url */ }
  return null;
}

// ---------------------------------------------------------------- 2. pick the real menu, clean it

function canon(href, base) {
  try {
    const u = new URL(href, base);
    if (!/^https?:$/.test(u.protocol)) return null;
    u.hash = '';
    for (const k of [...u.searchParams.keys()]) if (/^(utm_|ref$|variant$|sort_by$|page$|orderby$|paged$)|_lang$/.test(k)) u.searchParams.delete(k);
    // keep www. as the shop wrote it: some shops 301 the bare domain, some refuse it
    // trailing slashes go (/collections/x/ = /collections/x), but never the root's own "/":
    // https://ggas.shop/?gg_category=flowers must not become https://ggas.shop?gg_category=…
    if (u.pathname.length > 1) u.pathname = u.pathname.replace(/\/+$/, '');
    return u.href;
  } catch { return null; }
}

function hostOf(url) { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } }

// Account, cart and login pages are never categories (the language toggles on ggas.shop point at
// /mein-konto?gg_lang=en).
const ACCOUNT_PATH = /\/(mein-konto|my-account|mon-compte|mi-cuenta|account|login|wp-login\.php|register|lost-password|cart|panier|warenkorb|carrito|checkout|kasse|commande|wishlist)(\/|$)/i;
/** A URL whose category lives in the query string: ?gg_category=x, ?product_cat=x, ?category=x, ?cat=x. */
export function categoryQuery(href) {
  try {
    for (const k of new URL(href).searchParams.keys()) if (/(^|_)(category|categorie|kategorie|cat|collection|product_cat|tag|type)$/i.test(k)) return k;
  } catch { /* not a url */ }
  return null;
}
const PRODUCT_PATH = /\/(products?|produit|produkt|item|p)\/[^/]+|\/[^/]+-p\d+\.html$/i;

function scoreTree(root, base) {
  const host = hostOf(base);
  let links = 0; let depth = 0;
  const walk = (n, d) => {
    for (const c of n.children) {
      const h = c.href && canon(c.href, base);
      if (h && hostOf(h) === host && !PRODUCT_PATH.test(h)) links += 1;
      depth = Math.max(depth, d);
      walk(c, d + 1);
    }
  };
  walk(root, 1);
  return links + depth * 6;
}

/**
 * The shop's category menu: the best-scoring list, with every other menu-like list merged in
 * (desktop mega-menu, mobile drawer and footer usually repeat each other with different depth).
 */
export function menuTree(html, base) {
  const candidates = parseLists(html)
    .map((t) => ({ t, s: scoreTree(t, base) }))
    .filter((x) => x.s >= 3)
    .sort((a, b) => b.s - a.s);
  if (!candidates.length) return { label: '', href: null, children: [] };
  const best = candidates[0].t;
  return best;
}

/**
 * Normalise a raw menu into category nodes:
 *  - absolute, canonical URLs on the shop's own host only (external apps/socials dropped)
 *  - info pages (about, blog, cart, login, home…) and product pages dropped
 *  - a child pointing at an ancestor's URL ('TOUS NOS PRODUITS') dropped
 *  - a parent whose URL repeats an ancestor's becomes a pure group (no URL of its own)
 *  - the same URL twice in the menu: only the first one is kept
 */
export function cleanTree(raw, base) {
  const host = hostOf(base);
  const seen = new Map();
  const info = rx(taxonomy().infoPages);
  let id = 0;
  const walk = (n, ancestors) => {
    const out = [];
    for (const c of n.children) {
      let href = c.href ? canon(c.href, base) : null;
      if (href && (hostOf(href) !== host || PRODUCT_PATH.test(href))) href = null;
      const label = cleanLabel(c.label);
      const path = href ? new URL(href).pathname : '';
      // home — but /?gg_category=flowers is a category page on the same path (ggas.shop)
      if (href && (path === '/' || path === '') && !categoryQuery(href)) href = null;
      if (href && ACCOUNT_PATH.test(path)) href = null;                              // login, cart, account
      const isInfo = !!label && info.test(norm(label)) && !classifyCategory(label, href || '').key;
      if (href && ancestors.includes(href)) href = null;                               // repeats a parent
      if (href && seen.has(href)) {
        // Same page again: keep the first node, but take this label if it is the better name.
        const kept = seen.get(href);
        kept.label = betterLabel(kept.label, label, href);
        href = null;
      }
      const children = walk(c, href ? [...ancestors, href] : ancestors);
      if (isInfo && !children.length) continue;
      if (!href && !children.length) continue;
      const node = { id: `n${++id}`, label: label && !(href && isCallToAction(label)) ? label : (href ? labelFromUrl(href) : label), url: href, children };
      if (href) { seen.set(href, node); node.lang = urlLang(href); }
      out.push(node);
    }
    return out;
  };
  const children = walk(raw, []);
  // a lone wrapper ('Shop' > everything) adds a click without adding meaning
  return children.length === 1 && !children[0].url ? children[0].children : children;
}

// ---------------------------------------------------------------- 2b. category filters outside the menu
//
// Some shops keep the categories out of the <ul> menu: a row of filter pills above the products
// (ggas.shop: "All products · Destillat · Extracts · Flowers · Hash …" under its "Shop" entry), as
// plain <a> links, <button data-category="…">, radio inputs or a <select name="gg_category">.
// The menu reader only reads lists, so the scan saw "Custom Lab" and "Customkitchen" and nothing else.

const ALL_WORDS = /^(all|alle|tous|todos|tutti)(\s+(products?|produkte|artikel|les produits|nos produits|productos|prodotti|items|categories|kategorien))?$|^(show all|alles|tout|shop all|everything)$/i;
const CAT_PATH = /\/(product-category|produkt-kategorie|kategorie|categorie-produit|categorie|category|categories|categoria|catalog)\/[^/?#]+/i;
const DATA_CAT = /\bdata-(?:[\w-]*?)(category|categorie|kategorie|cat|filter|term|slug)\s*=\s*["']([^"']+)["']/i;

function textOf(inner) {
  return decode(String(inner || '').replace(/<(script|style|svg)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

/**
 * Category pages linked from anywhere on the page, not just the menu: [{ label, href }], canonical,
 * same host, no "All products", no account/cart pages. Buttons and radios that only carry a slug
 * become URLs with the query key the shop uses elsewhere (or the input/select's own name).
 */
export function categoryLinks(html, base) {
  const host = hostOf(base);
  const out = []; const seen = new Set();
  let key = null;                                   // the shop's own query key, e.g. gg_category
  const push = (label, href) => {
    const h = href && canon(href, base);
    if (!h || hostOf(h) !== host || seen.has(h)) return;
    const u = new URL(h);
    if (ACCOUNT_PATH.test(u.pathname) || PRODUCT_PATH.test(h)) return;
    const q = categoryQuery(h);
    if (!q && !CAT_PATH.test(u.pathname)) return;
    const v = q ? u.searchParams.get(q) : '';
    if (q && (!v || /^(all|alle|\*|0|-1)$/i.test(v))) return;          // "All products" is the whole shop
    if (label && ALL_WORDS.test(label)) return;
    seen.add(h);
    out.push({ label: label || labelFromUrl(h) || v, href: h });
  };
  const body = String(html || '').replace(/<head\b[\s\S]*?<\/head>/i, '').replace(/<(script|style|template|noscript)\b[\s\S]*?<\/\1>/gi, ' ');
  // 1. plain links
  for (const m of body.matchAll(/<a\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/a>/gi)) {
    const href = (m[1].match(/\bhref\s*=\s*["']([^"']*)["']/i) || [])[1];
    if (!href || /^(#|javascript:|mailto:|tel:)/i.test(href)) continue;
    const abs = canon(decode(href), base);
    const q = abs && categoryQuery(abs);
    if (q && !key) key = q;
    push(textOf(m[2]) || (m[1].match(/\b(?:title|aria-label)\s*=\s*["']([^"']+)["']/i) || [])[1] || '', decode(href));
  }
  // 2. <select name="gg_category"><option value="flowers">Flowers</option>
  for (const m of body.matchAll(/<select\b[^>]*\bname\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/select>/gi)) {
    if (!categoryQuery(`https://x.test/?${m[1]}=1`)) continue;
    key = key || m[1];
    for (const o of m[2].matchAll(/<option\b[^>]*\bvalue\s*=\s*["']([^"']*)["'][^>]*>([\s\S]*?)<\/option>/gi)) {
      if (o[1]) push(textOf(o[2]), `/?${m[1]}=${encodeURIComponent(decode(o[1]))}`);
    }
  }
  // 3. <input type="radio" name="gg_category" value="flowers"> with its <label>
  for (const m of body.matchAll(/<input\b([^>]*)>([\s\S]{0,300}?)(?=<input\b|<\/(?:label|li|div|form)>)/gi)) {
    const name = (m[1].match(/\bname\s*=\s*["']([^"']+)["']/i) || [])[1];
    const value = (m[1].match(/\bvalue\s*=\s*["']([^"']*)["']/i) || [])[1];
    if (!name || !value || !/type\s*=\s*["']?(radio|checkbox)/i.test(m[1]) || !categoryQuery(`https://x.test/?${name}=1`)) continue;
    key = key || name;
    push(textOf(m[2]), `/?${name}=${encodeURIComponent(decode(value))}`);
  }
  // 4. <button data-category="flowers">Flowers</button> — a slug only; needs the shop's query key
  for (const m of body.matchAll(/<(button|li|span|label|div)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi)) {
    const d = m[2].match(DATA_CAT);
    if (!d) continue;
    const slug = decode(d[2]).trim();
    const rest = body.slice(m.index + m[0].length, m.index + m[0].length + 400);
    const end = rest.search(new RegExp(`</${m[1]}>`, 'i'));
    const label = textOf(end >= 0 ? rest.slice(0, end) : '');
    if (!slug || /^(all|alle|\*|0|-1)$/i.test(slug) || /^https?:/i.test(slug) || label.length > 40) continue;
    const k = key || (/category|categorie|kategorie|cat/i.test(d[1]) ? (m[2].match(/\bdata-([\w-]*?(?:category|categorie|kategorie|cat))\s*=/i) || [])[1].replace(/-/g, '_') : null);
    if (k) push(label, `/?${k}=${encodeURIComponent(slug)}`);
  }
  return out;
}

/**
 * Add the category pages the menu did not show. They hang under the menu entry that points at the
 * shop page itself ("Shop" on ggas.shop, dropped by cleanTree because it is the home page), or under
 * a "Shop" group when there is none.
 */
export function addCategoryLinks(nodes, raw, html, base) {
  const have = new Set();
  const walk = (l) => { for (const n of l) { if (n.url) have.add(n.url); walk(n.children); } };
  walk(nodes);
  const extra = categoryLinks(html, base).filter((x) => !have.has(x.href));
  // one stray link (a banner, a breadcrumb) is not a filter row; a real row has several
  if (!extra.length || (nodes.length && extra.length < 2)) return nodes;
  // the shop entry: a top-level menu link to "/" (or /shop) that is not called "Home"
  let label = '';
  for (const c of (raw && raw.children) || []) {
    const h = c.href && canon(c.href, base);
    if (!h || hostOf(h) !== hostOf(base)) continue;
    const p = new URL(h).pathname;
    if ((p === '/' || /^\/(shop|boutique|store|produkte|products|alle-produkte)$/i.test(p)) && !categoryQuery(h) && !/^(home|start|accueil|startseite|inicio)$/i.test(cleanLabel(c.label))) { label = cleanLabel(c.label); break; }
  }
  let id = 0;
  const kids = extra.map((x) => ({ id: `c${++id}`, label: cleanLabel(x.label), url: x.href, children: [], lang: urlLang(x.href) }));
  // When the menu found nothing at all, the filters are the tree.
  if (!nodes.length) return kids;
  return [{ id: 'cshop', label: label || 'Shop', url: null, children: kids }, ...nodes];
}

// ---------------------------------------------------------------- 3. platform data

/** Attach Shopify collection counts and add collections the menu does not show. */
export function mergeShopifyCollections(nodes, collections, base) {
  if (!Array.isArray(collections) || !collections.length) return nodes;
  const byUrl = new Map();
  const walk = (list) => { for (const n of list) { if (n.url) byUrl.set(n.url, n); walk(n.children); } };
  walk(nodes);
  const extra = [];
  for (const c of collections) {
    const url = canon(`/collections/${c.handle}`, base);
    const count = Number(c.products_count ?? c.productsCount ?? NaN);
    const hit = byUrl.get(url);
    if (hit) { if (Number.isFinite(count)) hit.count = count; continue; }
    if (/^(all|frontpage|home|accueil)$/i.test(c.handle) || count === 0) continue;
    extra.push({ id: `c-${c.handle}`, label: c.title, url, children: [], count: Number.isFinite(count) ? count : undefined, hidden: true });
  }
  if (extra.length) nodes.push({ id: 'not-in-menu', label: 'Not in the menu', url: null, children: extra, hidden: true });
  return nodes;
}

/** WooCommerce Store API categories ({id, name, parent, permalink, count}) as a tree. */
export function treeFromWooCategories(cats, base) {
  const nodes = new Map();
  for (const c of cats || []) {
    const url = canon(c.permalink, base);
    nodes.set(c.id, { id: `w${c.id}`, label: decode(c.name || ''), url, lang: urlLang(url), count: Number(c.count) || 0, children: [], parent: c.parent || 0 });
  }
  const roots = [];
  for (const n of nodes.values()) {
    const p = n.parent && nodes.get(n.parent);
    if (p) p.children.push(n); else roots.push(n);
    delete n.parent;
  }
  const prune = (list) => list.filter((n) => { n.children = prune(n.children); return n.count > 0 || n.children.length; });
  return prune(roots);
}

// ---------------------------------------------------------------- 4. names for the bot

/** 'Golden Vibe' -> 'GV', 'Leaf-gold' -> 'LG', 'Madame' -> 'MA'. */
export function shopPrefix(siteName) {
  const words = String(siteName || '')
    .replace(/\b(officiel|official|offiziell|shop|store|boutique|online|eu|fr|de)\b/gi, ' ')
    .split(/[\s\-_.]+/).filter((w) => /\p{L}/u.test(w));
  if (!words.length) return 'SH';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return words.slice(0, 3).map((w) => w[0]).join('').toUpperCase();
}

/**
 * The shop's name. og:site_name or <title> when they actually name the shop; the domain otherwise.
 * delta-lab.eu says og:site_name "Legal THC" (a slogan) — the bot should call it Delta Lab, not LT.
 */
export function siteNameOf(html = '', base = '') {
  const host = hostOf(base);
  const label = host.split('.').slice(0, -1).join('.') || host.split('.')[0] || '';
  const fromDomain = label.replace(/[-_.]+/g, ' ').trim().replace(/\b\p{L}/gu, (c) => c.toUpperCase());
  const squash = (x) => norm(x).replace(/[^a-z0-9]/g, '');
  const dom = squash(label);
  const names = (x) => {
    const q = squash(x);
    if (!q || !dom) return false;
    // "Leaf-gold" ↔ leafgold, "Golden Vibe" ↔ goldenvibeofficiel, "GG" ↔ ggas
    return dom.includes(q) || q.includes(dom) || (q.length >= 3 && dom.startsWith(q.slice(0, 3)) && q.length <= dom.length + 4);
  };
  const og = (html.match(/property=["']og:site_name["'][^>]*content=["']([^"']+)/i) || html.match(/content=["']([^"']+)["'][^>]*property=["']og:site_name/i) || [])[1];
  if (og && names(decode(og))) return decode(og).trim();
  const title = (html.match(/<title[^>]*>([^<]+)/i) || [])[1];
  if (title) {
    for (const part of decode(title).split(/\s[|–—:\/-]\s|[|–—]/)) if (names(part)) return part.trim();
  }
  return fromDomain || (og ? decode(og).trim() : label);
}

/**
 * Classify every node and give it the name the bot will use:
 *   'GV Flower Δ-9 (fleurs)', 'GV Hash CBD (résines)', 'LG Vapes & carts THCA (cartouches & vapes)'
 * The English name leads, the shop's own language follows in brackets, so the same category reads
 * the same across French and German shops. Children inherit CBD/Δ-9 from their parent menu.
 */
export function nameTree(nodes, { prefix, lang = 'en', inherit = null } = {}) {
  const used = new Map();
  const shortcuts = new Set();
  const all = [];
  const walk = (list, parentQual, depth) => {
    for (const n of list) {
      const c = classifyCategory(n.label, n.url || '');
      const qual = c.qualifier || parentQual;
      n.category = c.key;
      n.qualifier = qual ? qual.label : null;
      n.depth = depth;
      if (!n.url) {
        // A header with no page of its own ('Feuilles - blunts - filtres - autres') keeps the
        // shop's words: it only groups its children and is never watched itself.
        n.title = titleCase(n.label.replace(/\s+[-–]\s+/g, ', '));
        n.local = null;
        n.code = null;
      } else if (c.key) {
        const en = categoryName(c.key, 'en');
        const nl = n.lang || lang;
        const local = nl !== 'en' ? categoryName(c.key, nl) : null;
        n.title = `${en}${qual ? ` ${qual.label}` : ''}`;
        n.local = local && norm(local) !== norm(en) ? local : null;
        n.code = `${c.code}${qual ? qual.code : ''}`;
      } else {
        n.title = titleCase(n.label);
        n.local = null;
        n.code = norm(n.label).replace(/\s+/g, '').slice(0, 3) || 'x';
      }
      if (n.url) all.push(n);
      walk(n.children, qual, depth + 1);
    }
  };
  walk(nodes, inherit, 0);

  // Two different pages that classify the same ('Briquets originaux', 'Clipper collections'
  // are both Lighters) keep the shop's own words so they stay distinguishable.
  // When the clash is a parent and its narrower child ('Blüten' > 'Indoor Blüten'), the parent
  // keeps the clean name; siblings at the same depth all keep their own words.
  const groups = new Map();
  // Clashes are judged within one language: "Fleurs" (fr) and "Flowers" (/en/) are the same
  // category in two languages, not two categories that need the shop's words to tell apart.
  const gk = (n) => `${n.lang || lang}|${n.title}`;
  for (const n of all) groups.set(gk(n), [...(groups.get(gk(n)) || []), n]);
  const keepsClean = new Set();
  for (const g of groups.values()) {
    if (g.length === 1) { keepsClean.add(g[0]); continue; }
    const top = Math.min(...g.map((n) => n.depth));
    const atTop = g.filter((n) => n.depth === top);
    if (atTop.length === 1) keepsClean.add(atTop[0]);
  }
  for (const n of all) {
    const clash = !keepsClean.has(n);
    const own = titleCase(n.label).replace(/\((?:[^)]*)\)/g, '').trim();
    n.name = clash
      ? `${prefix} ${n.title} · ${own}`
      : `${prefix} ${n.title}${n.local ? ` (${n.local})` : ''}`;
    let sc = `${prefix}${n.code}`.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 10);
    // The /en/ twin of a French category gets /dlflen rather than /dlfl2.
    if (shortcuts.has(sc) && n.lang && n.lang !== lang && !shortcuts.has(`${sc.slice(0, 8)}${n.lang}`)) sc = `${sc.slice(0, 8)}${n.lang}`;
    if (shortcuts.has(sc)) { let i = 2; while (shortcuts.has(`${sc.slice(0, 9)}${i}`)) i += 1; sc = `${sc.slice(0, 9)}${i}`; }
    shortcuts.add(sc);
    n.shortcut = sc;
    used.set(n.url, n);
  }
  return nodes;
}

// ---------------------------------------------------------------- 5. selection -> watches

/**
 * Turn ticked node ids into watches the bot can add.
 * A ticked child under a ticked parent whose page already lists everything below it is not
 * watched twice: it is reported in `covered` instead, so a product alerts once.
 * Pass { separate: true } to watch each ticked page on its own anyway (separate Telegram topics).
 */
export function planWatches(nodes, selectedIds, { separate = false, siteName = '', lang = 'en' } = {}) {
  const picked = new Set(selectedIds);
  const watches = [];
  const covered = [];
  const walk = (list, coveredBy) => {
    for (const n of list) {
      const isPicked = picked.has(n.id) && n.url;
      if (isPicked && coveredBy && !separate) covered.push({ id: n.id, name: n.name, by: coveredBy.name });
      else if (isPicked) watches.push({
        url: n.url, name: n.name, shortcut: n.shortcut,
        category: n.category, qualifier: n.qualifier, shopLabel: n.label, lang, shop: siteName,
        expectedCount: n.count ?? null,
      });
      walk(n.children, isPicked && !separate ? (coveredBy || n) : coveredBy);
    }
  };
  walk(nodes, null);
  return { watches, covered };
}

/** Plain-text tree for the CLI and for logs. */
export function renderTree(nodes, { showHidden = true } = {}) {
  const lines = [];
  const walk = (list, pad) => {
    for (const n of list) {
      if (n.hidden && !showHidden && !n.children.length) continue;
      const count = n.count != null ? ` · ${n.count} items` : '';
      const what = n.url ? `${n.name}  [/${n.shortcut}]${count}` : `▸ ${n.title || n.label}`;
      lines.push(`${pad}${what}${n.url ? `\n${pad}    shop: "${n.label}" → ${n.url}` : ''}`);
      walk(n.children, `${pad}   `);
    }
  };
  walk(nodes, '');
  return lines.join('\n');
}
