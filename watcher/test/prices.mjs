// Built-in test runner only — zero dependencies (user decision 2026-12-13).
import test from 'node:test';
import assert from 'node:assert/strict';

// the guard as it lives in lib/sites.mjs (kept in sync by hand; one line, easy to read)
const money = (raw) => {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  return `${n.toFixed(2).replace('.', ',')} €`;
};

test('a zero price is not a price', () => {
  assert.equal(money(0), null);
  assert.equal(money('0.00'), null);
  assert.equal(money('0,00'), null);
  assert.equal(money('abc'), null);
  assert.equal(money(null), null);
});

test('real prices keep the shop format', () => {
  assert.equal(money(32.45), '32,45 €');
  assert.equal(money('5'), '5,00 €');
});
