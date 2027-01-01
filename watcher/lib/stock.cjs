'use strict';
// Shared engine file: identical in miss-delta (bot/lib) and SiteSentry (watcher/lib).
//
// Stock state from what the shop actually said. One source for the list, the item view, the
// dashboard and the change detection.
//
// A size carries `soldOut: true` (the shop said sold out), `soldOut: false` (the shop said available)
// or no flag at all (the shop said nothing). Before 1.39 a missing flag counted as available, so a
// product whose page shows no stock information appeared green even when it was sold out.

/** true / false when the shop stated it, null when it did not. */
function sizeSoldOut(v) {
  return v && typeof v.soldOut === 'boolean' ? v.soldOut : null;
}

/**
 * 'in' | 'out' | null for one product.
 * - every size has a stated flag → out when all are sold out, in when any is available
 * - otherwise the product-level state the shop stated (listing badge, product page)
 * - otherwise any size stated available → in
 * - otherwise null: unknown, and shown as such — never as in stock
 */
function stockOf(item) {
  if (!item) return null;
  const sizes = Array.isArray(item.variants) ? item.variants : [];
  const stated = sizes.map(sizeSoldOut);
  if (sizes.length && stated.every((s) => s !== null)) return stated.some((s) => s === false) ? 'in' : 'out';
  if (item.stock === 'in' || item.stock === 'out') return item.stock;
  if (stated.some((s) => s === false)) return 'in';
  return null;
}

/** Keep a size's stock flag only when the source stated one. */
function withStatedStock(v, soldOut) {
  const out = { ...v };
  delete out.soldOut;
  if (soldOut === true || soldOut === false) out.soldOut = soldOut;
  return out;
}

module.exports = { stockOf, sizeSoldOut, withStatedStock };
