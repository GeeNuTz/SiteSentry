// Zero-dependency tests for product identity (node:test only).
import test from 'node:test';
import assert from 'node:assert/strict';
import { diffProducts } from '../lib/vendor/diff.mjs';

const p = (name, price, url) => ({ name, price, url });

test('a rename with the same handle is not "gone + new"', () => {
  const before = [p('10GR BACIO GELATO (A-9 THC)', '80,00 €', 'https://shop.tld/products/bacio-10gr')];
  const after = [p('BACIO GÉLATO ÉD. NOËL LIMITÉE (A-9 THC)', '80,00 €', 'https://shop.tld/products/bacio-10gr')];
  const d = diffProducts(before, after);
  assert.equal(d.added.length, 0);
  assert.equal(d.removed.length, 0);
  assert.equal(d.renamed.length, 1);
  assert.equal(d.renamed[0].was, '10GR BACIO GELATO (A-9 THC)');
});

test('a real removal is still a removal', () => {
  const d = diffProducts([p('A', '1,00 €', 'https://s/products/a')], []);
  assert.equal(d.removed.length, 1);
});

test('a genuine price change still reports', () => {
  const d = diffProducts(
    [p('A', '10,00 €', 'https://s/products/a')],
    [p('A', '8,00 €', 'https://s/products/a')],
  );
  assert.equal(d.updated.length, 1);
  assert.equal(d.updated[0].direction, 'down');
});

test('without handles it still falls back to the name', () => {
  const d = diffProducts([p('Same', '5,00 €')], [p('Same', '5,00 €')]);
  assert.equal(d.added.length + d.removed.length + d.updated.length, 0);
});

test('10GR X → X is a rename, not a replacement', () => {
  const before = [p('10GR BACIO GELATO ED. NOEL', '80,00 €', 'https://s/products/a-10gr')];
  const after = [p('BACIO GELATO ED. NOEL', '80,00 €', 'https://s/products/a')];
  const d = diffProducts(before, after);
  assert.equal(d.added.length, 0, 'nothing added');
  assert.equal(d.removed.length, 0, 'nothing removed');
  assert.equal(d.renamed.length, 1);
});

test('two genuinely different products still report as add + remove', () => {
  const d = diffProducts(
    [p('BLUE ZUSHI', '30,00 €', 'https://s/products/blue')],
    [p('PINK LEMONADE', '30,00 €', 'https://s/products/pink')],
  );
  assert.equal(d.added.length, 1);
  assert.equal(d.removed.length, 1);
  assert.equal(d.renamed.length, 0);
});
