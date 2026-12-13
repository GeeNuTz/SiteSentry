#!/usr/bin/env node
// SiteSentry CLI — the engine that used to live inside the bot, on its own.
//
//   node cli.mjs list
//   node cli.mjs add <url> [name] [minutes]
//   node cli.mjs check [--id X] [--refresh]
//   node cli.mjs watch [--every 60] [--once]
//   node cli.mjs discover <url>
//
// State lives in data/sites.json next to this file. No Telegram, no bot, no dashboard required.
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as Sites from './lib/sites.mjs';
import { notify, channels } from './lib/notify.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const FILE = join(HERE, 'data', 'sites.json');
const argv = process.argv.slice(2);
const cmd = argv[0];
const flag = (name) => { const i = argv.indexOf(`--${name}`); return i > -1 ? argv[i + 1] || true : null; };

function load() {
  try { return Sites.loadSites(FILE); } catch { return { sites: [] }; }
}

if (cmd === 'list') {
  const data = load();
  if (!data.sites.length) { console.log('no sites yet — node cli.mjs add <url>'); process.exit(0); }
  for (const s of data.sites) {
    const ladders = (s.products || []).filter((p) => (p.variants || []).length).length;
    console.log(`${s.enabled === false ? '⏸' : '•'} ${s.id.padEnd(18)} ${String(s.products?.length || 0).padStart(3)} items  ${String(ladders).padStart(3)} ladders  ${s.error ? 'error: ' + s.error.slice(0, 50) : 'ok'}`);
  }
  process.exit(0);
}

if (cmd === 'add') {
  const url = argv[1];
  if (!url) { console.error('usage: node cli.mjs add <url> [name] [minutes]'); process.exit(2); }
  const data = load();
  Sites.addSite(data, { url, name: argv[2] || url, intervalMinutes: Number(argv[3]) || 300 });
  Sites.saveSites(FILE, data);
  console.log(`added ${url}`);
  process.exit(0);
}

if (cmd === 'discover') {
  const url = argv[1];
  if (!url) { console.error('usage: node cli.mjs discover <url>'); process.exit(2); }
  const res = await Sites.discoverCollections(url);
  console.log(JSON.stringify(res, null, 2));
  process.exit(0);
}

if (cmd === 'watch') {
  // The headless loop. One site at a time; alerts go through lib/notify.mjs.
  const every = Number(flag('every')) || 60;
  const once = argv.includes('--once');
  console.log(`watching every ${every}s · alerts: ${channels().join(', ') || 'none configured'}`);
  const tick = async () => {
    const data = load();
    for (const site of Sites.dueSites(data)) {
      try {
        const result = await Sites.checkSite(site, { allSites: data.sites });
        save(data);
        if (result.changed) {
          const msg = Sites.changeMessage(site, result);
          if (msg && channels().length) await notify(msg);
          if (msg) console.log(msg);
        }
      } catch (e) { console.error(`${site.id}: ${e.message}`); }
    }
  };
  await tick();
  if (!once) setInterval(() => { tick().catch((e) => console.error(e.message)); }, every * 1000);
  else process.exit(0);
} else if (cmd === 'check') {
  const data = load();
  const id = flag('id');
  const targets = id ? data.sites.filter((s) => s.id === id) : data.sites.filter((s) => s.enabled !== false);
  if (!targets.length) { console.log('nothing to check'); process.exit(0); }
  for (const site of targets) {
    const opts = flag('refresh') ? { refreshVariants: true, perRun: 10 } : {};
    try {
      const res = await Sites.checkSite(site, opts);
      Sites.saveSites(FILE, data);
      console.log(`${site.id}: via ${res.via} · ${res.count} items${res.changed ? ' · CHANGED' : ''}${res.error ? ' · ' + res.error : ''}`);
      const msg = Sites.changeMessage(site, res);
      if (msg) console.log(msg);
    } catch (e) {
      site.error = String(e.message || e);
      site.retryAt = Date.now() + 10 * 60000;
      Sites.saveSites(FILE, data);
      console.log(`${site.id}: error ${site.error}`);
    }
  }
  process.exit(0);
}

console.error('usage: node cli.mjs list|add|check|watch|discover');
process.exit(2);
