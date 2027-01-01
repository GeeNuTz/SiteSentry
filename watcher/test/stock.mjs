// Stock verdict: red only when the shop said sold out, green only when it said available,
// unknown when it said nothing. Before 1.39 a size without a stated flag counted as available,
// so sold-out products showed 🟢 (and products without sizes showed ⚪).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { extractVariants } from '../lib/vendor/extract.mjs';

const require = createRequire(import.meta.url);
const { stockOf, withStatedStock } = require('../lib/stock.cjs');

test('a size without a stated flag is unknown, never in stock', () => {
  assert.equal(stockOf({ variants: [{ label: '1 g', price: '8,50 €' }, { label: '5 g', price: '40,00 €' }] }), null);
  assert.equal(stockOf({ variants: [] }), null);
  assert.equal(stockOf({}), null);
});

test('all sizes stated sold out → out; any stated available → in', () => {
  assert.equal(stockOf({ variants: [{ soldOut: true }, { soldOut: true }] }), 'out');
  assert.equal(stockOf({ variants: [{ soldOut: true }, { soldOut: false }] }), 'in');
  assert.equal(stockOf({ variants: [{ soldOut: true }, {}], stock: 'out' }), 'out', 'partly stated sizes fall back to the product state');
  assert.equal(stockOf({ variants: [{ soldOut: false }, {}] }), 'in');
});

test('fully stated sizes win over a stale product flag', () => {
  assert.equal(stockOf({ stock: 'in', variants: [{ soldOut: true }, { soldOut: true }] }), 'out');
  assert.equal(stockOf({ stock: 'out', variants: [{ soldOut: false }] }), 'in');
});

test('product-level state is used when there are no sizes', () => {
  assert.equal(stockOf({ stock: 'out' }), 'out');
  assert.equal(stockOf({ stock: 'in' }), 'in');
});

test('withStatedStock keeps only stated flags', () => {
  assert.deepEqual(withStatedStock({ label: 'x', soldOut: false }, undefined), { label: 'x' });
  assert.deepEqual(withStatedStock({ label: 'x' }, true), { label: 'x', soldOut: true });
  assert.deepEqual(withStatedStock({ label: 'x' }, false), { label: 'x', soldOut: false });
});

test('extractors state stock only when the page does', () => {
  // Shopify embedded variants with and without "available"
  const shop = (avail) => `<script>var meta = {"product":{"variants":[{"title":"5 g","price":4000${avail}}]}};</script>`;
  const stated = extractVariants(shop(',"available":false'));
  assert.equal(stated.length, 1);
  assert.equal(stated[0].soldOut, true);
  const silent = extractVariants(shop(''));
  assert.equal(silent.length, 1);
  assert.equal(silent[0].soldOut, undefined, 'no "available" key → unknown');
  // quantity buttons carry no stock at all
  const buttons = extractVariants('<div><button>5GR (8,00€/GR)</button><button>10GR (7,50€/GR)</button></div>');
  assert.ok(buttons.length >= 2);
  for (const b of buttons) assert.equal(b.soldOut, undefined);
});
