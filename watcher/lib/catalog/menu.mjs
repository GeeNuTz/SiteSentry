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

// ---------------------------------------------------------------- 2. pick the real menu, clean it

function canon(href, base) {
  try {
    const u = new URL(href, base);
    if (!/^https?:$/.test(u.protocol)) return null;
    u.hash = '';
    for (const k of [...u.searchParams.keys()]) if (/^(utm_|ref$|variant$|sort_by$|page$)/.test(k)) u.searchParams.delete(k);
    // keep www. as the shop wrote it: some shops 301 the bare domain, some refuse it
    return u.href.replace(/\/+(\?|$)/, '$1');
  } catch { return null; }
}

function hostOf(url) { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } }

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
  const seen = new Set();
  const info = rx(taxonomy().infoPages);
  let id = 0;
  const walk = (n, ancestors) => {
    const out = [];
    for (const c of n.children) {
      let href = c.href ? canon(c.href, base) : null;
      if (href && (hostOf(href) !== host || PRODUCT_PATH.test(href))) href = null;
      const label = cleanLabel(c.label);
      const path = href ? new URL(href).pathname : '';
      if (href && (path === '/' || path === '')) href = null;                         // home
      const isInfo = !!label && info.test(norm(label)) && !classifyCategory(label, href || '').key;
      if (href && ancestors.includes(href)) href = null;                               // repeats a parent
      if (href && seen.has(href)) href = null;
      const children = walk(c, href ? [...ancestors, href] : ancestors);
      if (isInfo && !children.length) continue;
      if (!href && !children.length) continue;
      if (href) seen.add(href);
      out.push({ id: `n${++id}`, label: label || (href ? titleCase(href.split('/').pop().replace(/[-_]/g, ' ')) : ''), url: href, children });
    }
    return out;
  };
  const children = walk(raw, []);
  // a lone wrapper ('Shop' > everything) adds a click without adding meaning
  return children.length === 1 && !children[0].url ? children[0].children : children;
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
    nodes.set(c.id, { id: `w${c.id}`, label: decode(c.name || ''), url: canon(c.permalink, base), count: Number(c.count) || 0, children: [], parent: c.parent || 0 });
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

/** Site name from og:site_name, then <title>, then the host. */
export function siteNameOf(html = '', base = '') {
  const og = (html.match(/property=["']og:site_name["'][^>]*content=["']([^"']+)/i) || html.match(/content=["']([^"']+)["'][^>]*property=["']og:site_name/i) || [])[1];
  if (og) return decode(og).trim();
  const title = (html.match(/<title[^>]*>([^<]+)/i) || [])[1];
  if (title) return decode(title).split(/[|–—:\/]/)[0].trim();
  return hostOf(base).split('.')[0];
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
        const local = lang !== 'en' ? categoryName(c.key, lang) : null;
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
  for (const n of all) groups.set(n.title, [...(groups.get(n.title) || []), n]);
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
