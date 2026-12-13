// Shared engine file: identical in madame-haze (bot/lib) and SiteSentry (watcher/lib).

/** Pure diff of two product lists. No I/O, so it is the easiest thing to test and trust. */
import { normaliseName, parsePrice } from './extract.mjs';

/**
 * @param {Array<{name:string,price?:string|null}>} before
 * @param {Array<{name:string,price?:string|null}>} after
 * @returns {{added:Array, removed:Array, updated:Array}}
 */

// "10GR BACIO …" and "BACIO …" are the same product to a reader, but shops give them different handles
// when they change the packaging. Stripping a leading quantity makes the pair comparable.
const stripQty = (name) => String(name || '')
  .replace(/^\s*\d{1,4}\s*(gr|g|mg|kg)\b[\s.:-]*/i, '')
  .replace(/\s+/g, ' ')
  .trim()
  .toLowerCase();

// Shopify /products/<handle>, WooCommerce /product/<slug>, PrestaShop/French /produit/<slug>:
// the shop's own id for a product, stable across renames and repackaging.
const handleOf = (p) => {
  const raw = p.url || p.handle || '';
  const m = String(raw).match(/\/(?:products?|produits?|produkte?)\/([^/?#]+)/i);
  return m ? `url:${decodeURIComponent(m[1]).toLowerCase()}` : null;
};

/** The key a product is matched on between two checks. Shared by the diff and checkSite. */
export function productIdentity(p) {
  return handleOf(p) || normaliseName(p && p.name);
}

export function diffProducts(before = [], after = []) {
  const index = (list) => {
    const map = new Map();
    for (const p of list) {
      // A shop renaming a product must not look like "one gone, one new". The product handle is
      // stable across renames; fall back to the normalised name when the parser could not find it.
      const key = productIdentity(p);
      if (!key) continue;
      const prev = map.get(key);
      // Same name twice on a page (sizes/variants): keep the cheapest, it is what the shopper sees.
      if (prev) {
        const a = parsePrice(prev.price)?.amount ?? Infinity;
        const b = parsePrice(p.price)?.amount ?? Infinity;
        if (b < a) map.set(key, p);
      } else map.set(key, p);
    }
    return map;
  };

  const b = index(before);
  const a = index(after);
  const added = [];
  const removed = [];
  const updated = [];
  const renamed = [];

  for (const [key, p] of a) {
    if (!b.has(key)) { added.push({ name: p.name, price: p.price ?? null, url: p.url || null }); continue; }
    const old = b.get(key);
    if (old.name !== p.name) renamed.push({ name: p.name, was: old.name, price: p.price ?? null, url: p.url || null });
    const oldP = parsePrice(old.price);
    const newP = parsePrice(p.price);
    if (oldP && newP && oldP.amount !== newP.amount) {
      updated.push({ name: p.name, oldPrice: old.price, newPrice: p.price, direction: newP.amount < oldP.amount ? 'down' : 'up', url: p.url || null });
    }
  }
  for (const [key, p] of b) if (!a.has(key)) removed.push({ name: p.name, price: p.price ?? null, url: p.url || null });

  // A genuine replacement still reports as added/removed; only a quantity-only difference is a rename.
  for (let i = added.length - 1; i >= 0; i--) {
    const a = added[i];
    const key = stripQty(a.name);
    if (!key) continue;
    const j = removed.findIndex((r) => stripQty(r.name) === key);
    if (j === -1) continue;
    const r = removed[j];
    renamed.push({ name: a.name, was: r.name, price: a.price ?? null, url: a.url || null });
    added.splice(i, 1);
    removed.splice(j, 1);
  }

  return { added, removed, updated, renamed };
}

export function isEmptyChange(d) {
  if (!d) return true;
  const n = (k) => (Array.isArray(d[k]) ? d[k].length : 0);
  return n('added') + n('removed') + n('updated') + n('backInStock') + n('soldOut') + n('sizesOut') + n('sizesIn') + n('lowStock') === 0;
}

/** Human summary used by both the log and the Telegram message. */
export function summarise(monitor, d, { maxItems = 8 } = {}) {
  const lines = [];
  if (d.added.length) {
    lines.push(`🆕 ${d.added.length} new`);
    for (const p of d.added.slice(0, maxItems)) lines.push(`  + ${p.name}${p.price ? ` — ${p.price}` : ''}`);
    if (d.added.length > maxItems) lines.push(`  … ${d.added.length - maxItems} more`);
  }
  if (d.removed.length) {
    lines.push(`❌ ${d.removed.length} gone`);
    for (const p of d.removed.slice(0, maxItems)) lines.push(`  − ${p.name}${p.price ? ` — ${p.price}` : ''}`);
    if (d.removed.length > maxItems) lines.push(`  … ${d.removed.length - maxItems} more`);
  }
  if (d.updated.length) {
    lines.push(`💸 ${d.updated.length} price change(s)`);
    for (const p of d.updated.slice(0, maxItems)) {
      const arrow = p.direction === 'down' ? '↓' : '↑';
      lines.push(`  ${arrow} ${p.name}: ${p.oldPrice} → ${p.newPrice}`);
    }
    if (d.updated.length > maxItems) lines.push(`  … ${d.updated.length - maxItems} more`);
  }
  return `${monitor.name || monitor.url}\n${lines.join('\n')}`;
}
