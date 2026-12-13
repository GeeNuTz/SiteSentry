// vendored from GeeNuTz/SiteSentry watcher/diff.mjs — keep in sync with that file

/** Pure diff of two product lists. No I/O, so it is the easiest thing to test and trust. */
import { normaliseName, parsePrice } from './extract.mjs';

/**
 * @param {Array<{name:string,price?:string|null}>} before
 * @param {Array<{name:string,price?:string|null}>} after
 * @returns {{added:Array, removed:Array, updated:Array}}
 */
export function diffProducts(before = [], after = []) {
  const index = (list) => {
    const map = new Map();
    for (const p of list) {
      const key = normaliseName(p.name);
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

  for (const [key, p] of a) {
    if (!b.has(key)) { added.push({ name: p.name, price: p.price ?? null }); continue; }
    const old = b.get(key);
    const oldP = parsePrice(old.price);
    const newP = parsePrice(p.price);
    if (oldP && newP && oldP.amount !== newP.amount) {
      updated.push({ name: p.name, oldPrice: old.price, newPrice: p.price, direction: newP.amount < oldP.amount ? 'down' : 'up' });
    }
  }
  for (const [key, p] of b) if (!a.has(key)) removed.push({ name: p.name, price: p.price ?? null });

  return { added, removed, updated };
}

export function isEmptyChange(d) {
  return !d || (d.added.length === 0 && d.removed.length === 0 && d.updated.length === 0);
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
