// SiteSentry runtime (runner.mjs): data dir, one alert path, outbox retry. SiteSentry-only test
// (the other test files are shared with the bot).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DATA = mkdtempSync(join(tmpdir(), 'ss-data-'));
process.env.SITESENTRY_DATA = DATA;
process.env.BOT_TOKEN = '123:abc';               // the bot's own variable names work as fallbacks
process.env.CHAT_ID = '42';

// fake shop + fake Telegram
let telegramUp = true;
const sent = [];
let products = [{ title: 'Gelato', handle: 'gelato', variants: [{ title: '3.5g', price: '30', available: true }] }];
globalThis.fetch = async (url, init) => {
  const u = String(url);
  if (u.startsWith('https://api.telegram.org/bot123:abc/sendMessage')) {
    if (!telegramUp) return new Response(JSON.stringify({ ok: false, description: 'Bad Gateway' }), { status: 502 });
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: {} }));
  }
  if (u.startsWith('https://shop.test/collections/weed/products.json')) return new Response(JSON.stringify({ products }));
  return new Response('nope', { status: 404 });
};

const R = await import('../runner.mjs');

test('everything lives in SITESENTRY_DATA (the desktop app needs a writable folder)', () => {
  assert.equal(R.FILE, join(DATA, 'sites.json'));
  assert.equal(process.env.SITES_DATA_DIR, DATA, 'cooldowns too');
  assert.equal(process.env.SITES_AUTH_FILE, join(DATA, '.auth.json'), 'and logins');
  const data = R.Sites.loadSites(R.FILE);
  R.Sites.addSite(data, { url: 'https://shop.test/collections/weed', name: 'W', shortcut: 'w' });
  data.sites[0].deep = false;
  R.Sites.saveSites(R.FILE, data);
  assert.ok(existsSync(join(DATA, 'sites.json')));
});

test('one alert path: a change found by a check is sent once, as HTML, to the configured chat', async () => {
  assert.equal(R.notifyConfigured(), true, 'BOT_TOKEN / CHAT_ID accepted');
  const first = await R.runSiteCheck('w');
  assert.equal(first.result.first, true);
  assert.equal(sent.length, 0, 'the baseline is quiet');
  products = [...products, { title: 'Runtz', handle: 'runtz', variants: [{ title: '1g', price: '9', available: true }] }];
  const r = await R.runSiteCheck('w');
  assert.equal(r.result.changed, true);
  assert.equal(r.alerted, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].chat_id, '42');
  assert.equal(sent[0].parse_mode, 'HTML');
  assert.match(sent[0].text, /Runtz/);
  assert.equal(R.Sites.loadSites(R.FILE).sites[0].products.length, 2, 'stored through the merge-safe path');
});

test('the same site is never checked twice at once', async () => {
  const [a, b] = await Promise.all([R.runSiteCheck('w'), R.runSiteCheck('w')]);
  assert.ok(a.busy || b.busy);
});

test('a failed send waits in the outbox and goes out on the next sweep', async () => {
  telegramUp = false;
  products = [...products, { title: 'Zkittlez', handle: 'zk', variants: [{ title: '1g', price: '8', available: true }] }];
  const r = await R.runSiteCheck('w');
  assert.equal(r.alerted, false);
  const box = JSON.parse(readFileSync(join(DATA, 'outbox.json'), 'utf8'));
  assert.equal(box.length, 1);
  telegramUp = true;
  const before = sent.length;
  await R.flushOutbox();
  assert.equal(sent.length, before + 1);
  assert.match(sent[sent.length - 1].text, /Zkittlez/);
  assert.deepEqual(JSON.parse(readFileSync(join(DATA, 'outbox.json'), 'utf8')), []);
});
