import test from 'node:test';
import assert from 'node:assert/strict';
import { diffProducts, isEmptyChange, summarise } from '../diff.mjs';

const p = (name, price) => ({ name, price });

test('detects added and removed', () => {
  const d = diffProducts([p('A', '$10')], [p('B', '$20')]);
  assert.deepEqual(d.added.map((x) => x.name), ['B']);
  assert.deepEqual(d.removed.map((x) => x.name), ['A']);
  assert.equal(d.updated.length, 0);
});

test('detects price movement with direction', () => {
  const d = diffProducts([p('A', '$10')], [p('A', '$8')]);
  assert.equal(d.updated.length, 1);
  assert.equal(d.updated[0].direction, 'down');
  assert.equal(d.updated[0].oldPrice, '$10');
  assert.equal(d.updated[0].newPrice, '$8');
});

test('identical lists produce an empty diff', () => {
  assert.ok(isEmptyChange(diffProducts([p('A', '$10')], [p('A', '$10')])));
});

test('case/whitespace differences are not a change', () => {
  assert.ok(isEmptyChange(diffProducts([p('Sony  WH-1000XM5', '$10')], [p('sony wh-1000xm5', '$10')])));
});

test('duplicate names keep the cheapest variant', () => {
  const d = diffProducts([p('Shirt', '$30')], [p('Shirt', '$25'), p('Shirt', '$40')]);
  assert.equal(d.updated[0].newPrice, '$25');
});

test('summary mentions the counts and the move', () => {
  const d = diffProducts([p('A', '$10')], [p('B', '$20'), p('A', '$9')]);
  const s = summarise({ name: 'Shop' }, d);
  assert.match(s, /1 new/);
  assert.match(s, /1 price change/);
  assert.match(s, /A: \$10 → \$9/);
});
