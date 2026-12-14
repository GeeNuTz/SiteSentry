#!/usr/bin/env node
// SiteSentry CLI. Same engine as the Madame Haze bot (lib/), no bot required.
//
//   node cli.mjs list
//   node cli.mjs tree <shop url> [--prefix GV]       the shop's categories, named for tracking
//   node cli.mjs add <url> [name] [minutes] [--shortcut gvflt]
//   node cli.mjs check [--id X] [--refresh]
//   node cli.mjs watch                               keep checking, alert on Telegram
//   node cli.mjs test-notify
//
// Data: data/sites.json next to this file, or $SITESENTRY_DATA.
import { Sites, FILE, runSiteCheck, startWatching, sweep, sendTelegram, notifyConfigured } from './runner.mjs';

const argv = process.argv.slice(2);
const cmd = argv[0];
const flag = (name) => { const i = argv.indexOf(`--${name}`); return i > -1 ? (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true) : null; };
const positional = argv.filter((a, i) => !a.startsWith('--') && !(i > 0 && argv[i - 1].startsWith('--') && ['id', 'prefix', 'shortcut'].includes(argv[i - 1].slice(2))));

// No try/catch around loading: a damaged sites.json must stop here, not be replaced by an empty
// list on the next save (that is what 1.5 did).
const load = () => Sites.loadSites(FILE);

if (cmd === 'list') {
  const data = load();
  if (!data.sites.length) { console.log('no sites yet: node cli.mjs tree <shop url>, then node cli.mjs add <url>'); process.exit(0); }
  for (const s of data.sites) {
    const ladders = (s.products || []).filter((p) => (p.variants || []).length).length;
    const state = s.error ? `error: ${s.error.slice(0, 60)}` : 'ok';
    console.log(`${s.enabled === false ? '⏸' : '•'} /${String(s.shortcut || '').padEnd(10)} ${s.name.slice(0, 40).padEnd(40)} ${String(s.products?.length || 0).padStart(4)} items ${String(ladders).padStart(4)} sized  ${state}`);
  }
  process.exit(0);
}

if (cmd === 'tree') {
  const url = positional[1];
  if (!url) { console.error('usage: node cli.mjs tree <shop url> [--prefix GV] [--auth ggas]'); process.exit(2); }
  const { renderTree } = await import('./lib/catalog/index.mjs');
  const { profileForUrl } = await import('./lib/auth.mjs');
  const auth = typeof flag('auth') === 'string' ? flag('auth') : profileForUrl(url);
  let shop;
  try { shop = await Sites.discoverShopTree(url, { prefix: typeof flag('prefix') === 'string' ? flag('prefix') : undefined, auth }); }
  catch (e) { console.error(e.code === 'LOGIN_REQUIRED' ? `${e.message}\n  save a login in the dashboard (Settings → Site logins), or pass --auth <name>` : e.message); process.exit(1); }
  console.log(`${shop.siteName} · prefix ${shop.prefix} · ${shop.lang} · from ${shop.via}${auth ? ` · login ${auth}` : ''}\n`);
  console.log(renderTree(shop.nodes));
  console.log('\nadd one:  node cli.mjs add <url> "<name>" 300 --shortcut <shortcut>');
  process.exit(0);
}

if (cmd === 'add') {
  const url = positional[1];
  if (!url) { console.error('usage: node cli.mjs add <url> [name] [minutes] [--shortcut x] [--auth ggas]'); process.exit(2); }
  const data = load();
  const { profileForUrl } = await import('./lib/auth.mjs');
  const auth = typeof flag('auth') === 'string' ? flag('auth') : profileForUrl(url);
  Sites.addSite(data, { url, name: positional[2] || url, intervalMinutes: Number(positional[3]) || 300, shortcut: typeof flag('shortcut') === 'string' ? flag('shortcut') : null, auth });
  Sites.saveSites(FILE, data);
  const added = data.sites[data.sites.length - 1];
  console.log(`added ${added.name} as /${added.shortcut} — the first check is a quiet baseline`);
  process.exit(0);
}

if (cmd === 'check') {
  const data = load();
  const id = flag('id');
  const targets = typeof id === 'string' ? data.sites.filter((s) => s.id === id || s.shortcut === id) : data.sites.filter((s) => s.enabled !== false);
  if (!targets.length) { console.log('nothing to check'); process.exit(0); }
  for (const site of targets) {
    const r = await runSiteCheck(site.id, flag('refresh') ? { refreshVariants: true, perRun: 10 } : {});
    if (!r.site) continue;
    const { result } = r;
    console.log(`${site.id}: ${result.error ? `error ${result.error}` : `via ${result.via} · ${result.count} items${result.changed ? ' · CHANGED' : ''}${result.first ? ' · baseline' : ''}`}${r.alerted === false ? ' · alert queued' : ''}`);
    if (result.changed) console.log(Sites.changeMessage(r.site, result).replace(/<[^>]+>/g, ''));
  }
  process.exit(0);
}

if (cmd === 'watch') {
  if (!notifyConfigured()) console.log('Telegram not configured (SITESENTRY_BOT_TOKEN + SITESENTRY_CHAT_ID): changes are stored, not sent');
  console.log('watching — ctrl-c to stop');
  startWatching();
  await sweep();
} else if (cmd === 'test-notify') {
  if (!notifyConfigured()) { console.error('set SITESENTRY_BOT_TOKEN and SITESENTRY_CHAT_ID first'); process.exit(1); }
  console.log((await sendTelegram('🛰 SiteSentry test message')) ? 'sent' : 'failed');
  process.exit(0);
} else if (cmd !== 'watch') {
  console.error('usage: node cli.mjs list | tree <url> | add <url> [name] [minutes] | check [--id x] [--refresh] | watch | test-notify');
  process.exit(2);
}
