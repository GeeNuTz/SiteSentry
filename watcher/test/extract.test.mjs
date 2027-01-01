import test from 'node:test';
import assert from 'node:assert/strict';
import { extractProducts, parsePrice, normaliseName } from '../extract.mjs';

test('parsePrice handles EU and US formats', () => {
  assert.equal(parsePrice('1.299,00 €').amount, 1299);
  assert.equal(parsePrice('1.299,00 €').currency, 'EUR');
  assert.equal(parsePrice('$1,299.00').amount, 1299);
  assert.equal(parsePrice('$1,299.00').currency, 'USD');
  assert.equal(parsePrice('12.50').amount, 12.5);
  assert.equal(parsePrice('EUR 1.299,00').currency, 'EUR');
  assert.equal(parsePrice('n/a'), null);
});

test('normaliseName collapses case, tags and whitespace', () => {
  assert.equal(normaliseName('  <b>Sony   WH-1000XM5</b> '), 'sony wh-1000xm5');
  assert.equal(normaliseName('A&amp;B'), 'a&b');
});

test('JSON-LD product wins and carries its offer price', () => {
  const html = `<html><head><script type="application/ld+json">
    {"@context":"https://schema.org","@type":"Product","name":"Steam Deck OLED",
     "offers":{"@type":"Offer","price":"549.00","priceCurrency":"EUR"}}
  </script></head><body><a href="/x">Steam Deck OLED 549,00 €</a></body></html>`;
  const r = extractProducts(html);
  assert.equal(r.via, 'json-ld');
  assert.deepEqual(r.items.map((i) => i.name), ['Steam Deck OLED']);
  assert.equal(r.items[0].price, '549.00');
});

test('ItemList of products is flattened', () => {
  const html = `<script type="application/ld+json">
    {"@type":"ItemList","itemListElement":[
      {"@type":"ListItem","item":{"@type":"Product","name":"A","offers":{"price":"10","priceCurrency":"USD"}}},
      {"@type":"ListItem","item":{"@type":"Product","name":"B","offers":{"price":"20","priceCurrency":"USD"}}}]}
  </script>`;
  const r = extractProducts(html);
  assert.deepEqual(r.items.map((i) => i.name), ['A', 'B']);
});

test('one broken JSON-LD block does not kill the page', () => {
  const html = `<script type="application/ld+json">{not json}</script>
  <script type="application/ld+json">{"@type":"Product","name":"Still Here"}</script>`;
  assert.deepEqual(extractProducts(html).items.map((i) => i.name), ['Still Here']);
});

test('falls back to product meta tags', () => {
  const html = `<meta property="og:title" content="Mystery Box">
    <meta property="product:price:amount" content="19.99">
    <meta property="product:price:currency" content="GBP">`;
  const r = extractProducts(html);
  assert.equal(r.via, 'meta');
  assert.equal(r.items[0].name, 'Mystery Box');
  assert.equal(r.items[0].price, '19.99');
});

test('anchor heuristic needs a price and strips it from the name', () => {
  const html = `<a href="/p1">Vintage Lamp — 45,00 €</a><a href="/p2">About us</a>`;
  const r = extractProducts(html);
  assert.equal(r.via, 'anchor');
  assert.deepEqual(r.items.map((i) => i.name), ['Vintage Lamp']);
});

test('empty input is empty, not a throw', () => {
  assert.deepEqual(extractProducts('').items, []);
  assert.deepEqual(extractProducts(null).items, []);
});
