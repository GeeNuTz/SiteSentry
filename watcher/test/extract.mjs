// Zero-dependency: the bundle widget HTML-escapes its JSON, and URLs inside labels use \/.
import test from 'node:test';
import assert from 'node:assert/strict';
import { extractVariants } from '../lib/vendor/extract.mjs';

test('woo bundle widget: escaped label/price pairs', () => {
  const html = `<script>{"14674":{&quot;label&quot;:&quot;14g (1\\/2oz)&quot;,&quot;price&quot;:174.9,`
    + `&quot;attrs&quot;:{&quot;attribute_pa_poids&quot;:&quot;14g-1-2oz&quot;}},`
    + `"14675":{&quot;label&quot;:&quot;28g (1oz)&quot;,&quot;price&quot;:337.9}}</script>`;
  const v = extractVariants(html);
  assert.equal(v.length, 2);
  assert.equal(v[0].label, '14g (1/2oz)');
  assert.equal(v[0].price, '174,90 €');
  assert.equal(v[0].source, 'woo-bundle-json');
});

test('a zero price is ignored', () => {
  const html = `<div>{&quot;label&quot;:&quot;x&quot;,&quot;price&quot;:0}</div>`;
  assert.equal(extractVariants(html).length, 0);
});
