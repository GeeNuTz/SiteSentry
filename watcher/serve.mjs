#!/usr/bin/env node
// SiteSentry — standalone dashboard.
//
//   node serve.mjs            http://127.0.0.1:8789
//   SITESENTRY_PORT=9000 SITESENTRY_TOKEN=secret node serve.mjs
//
// One process, no build step, no bundler, no framework: the UI is a string in this file and the
// API is JSON over http. Same engine as `cli.mjs` (lib/sites.mjs), same data file.
import http from 'node:http';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as Sites from './lib/sites.mjs';
import { notify, channels } from './lib/notify.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const FILE = join(HERE, 'data', 'sites.json');
const PORT = Number(process.env.SITESENTRY_PORT) || 8789;
const HOST = process.env.SITESENTRY_HOST || '127.0.0.1';
const TOKEN = process.env.SITESENTRY_TOKEN || '';

const load = () => { try { return Sites.loadSites(FILE); } catch { return { sites: [] }; } };
const save = (data) => { mkdirSync(dirname(FILE), { recursive: true }); Sites.saveSites(FILE, data); };

// A check takes seconds; the user may add or delete another site meanwhile. Saving the whole snapshot
// afterwards undid those edits. Re-read and replace only the site this check owned.
function saveOne(site) {
  try {
    const fresh = load();
    const i = fresh.sites.findIndex((x) => x.id === site.id);
    if (i === -1) return;                       // deleted while we were checking: leave it deleted
    fresh.sites[i] = site;
    save(fresh);
  } catch { save({ sites: [site] }); }
}
// The watch loop. Without it the standalone app only checks when you press a button, which is not a
// watcher. One site at a time, never in parallel: a burst is what earns a rate limit.
const WATCH_MS = Number(process.env.SITESENTRY_WATCH_MS) || 60000;
let watching = false;

async function watchOnce() {
  if (watching) return;
  watching = true;
  try {
    const data = load();
    const due = Sites.dueSites(data);
    for (const site of due) {
      try {
        const result = await Sites.checkSite(site, { allSites: data.sites });
        saveOne(site);
        if (result.changed) {
          const msg = Sites.changeMessage(site, result);
          if (msg) {
            try { await notify(msg); } catch (e) { console.error('notify failed:', e.message); }
          }
        }
      } catch (e) {
        site.error = String(e.message || e);
        site.lastChecked = Date.now();
        site.retryAt = Date.now() + 10 * 60000;
        saveOne(site);
      }
    }
  } finally { watching = false; }
}

const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
const body = (req) => new Promise((resolve) => { let b = ''; req.on('data', (c) => { b += c; if (b.length > 2e6) req.destroy(); }); req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch { resolve({}); } }); });

// A site summary: what the dashboard needs to render one row.
function summarise(site) {
  const items = site.products || [];
  const ladders = items.filter((p) => (p.variants || []).length).length;
  const out = items.filter((p) => p.stock === 'out').length;
  return {
    id: site.id, name: site.name, url: site.url, enabled: site.enabled !== false,
    intervalMinutes: site.intervalMinutes, count: items.length, ladders, outOfStock: out,
    lastChecked: site.lastChecked || 0, error: site.error || null, facet: site.facet || null,
    products: items.slice(0, 200).map((p) => ({
      name: p.name, price: p.price, priceMax: p.priceMax || null, url: p.url || null,
      stock: p.stock || null, facets: p.facets || [],
      variants: (p.variants || []).slice(0, 12).map((v) => ({ label: v.label, price: v.price, soldOut: !!v.soldOut })),
    })),
  };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (TOKEN) {
    const q = url.searchParams.get('token');
    const cookie = (req.headers.cookie || '').match(/(?:^|; )sitesentry=([^;]+)/);
    const given = req.headers['x-sitesentry-token'] || q || (cookie && decodeURIComponent(cookie[1]));
    const isShell = url.pathname === '/' || url.pathname === '/sw.js' || url.pathname === '/manifest.webmanifest' || url.pathname === '/icon.svg';
    if (q === TOKEN) res.setHeader('set-cookie', `sitesentry=${encodeURIComponent(TOKEN)}; Path=/; SameSite=Strict; HttpOnly`);
    if (given !== TOKEN && !isShell) return json(res, 401, { error: 'token required' });
  }

  if (url.pathname === '/manifest.webmanifest') {
    res.writeHead(200, { 'content-type': 'application/manifest+json', 'cache-control': 'no-store' });
    return res.end(JSON.stringify(MANIFEST));
  }
  if (url.pathname === '/sw.js') {
    res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' });
    return res.end(SW);
  }
  if (url.pathname === '/icon.svg') {
    res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'max-age=86400' });
    return res.end(ICON);
  }

  if (url.pathname === '/' && req.method === 'GET') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    return res.end(PAGE);
  }

  if (url.pathname === '/api/sites' && req.method === 'GET') {
    return json(res, 200, load().sites.map(summarise));
  }

  if (url.pathname === '/api/discover' && req.method === 'POST') {
    const b = await body(req);
    if (!b.url) return json(res, 400, { error: 'url required' });
    try { return json(res, 200, await Sites.discoverCollections(String(b.url))); }
    catch (e) { return json(res, 400, { error: String(e.message || e) }); }
  }

  if (url.pathname === '/api/sites' && req.method === 'POST') {
    const b = await body(req);
    try {
      const data = load();
      Sites.addSite(data, {
        url: String(b.url || ''),
        name: String(b.name || b.url || ''),
        intervalMinutes: Number(b.intervalMinutes) || 300,
        facet: b.facet ? String(b.facet) : null,
      });
      save(data);
      return json(res, 200, { ok: true });
    } catch (e) { return json(res, 400, { error: String(e.message || e) }); }
  }

  const m = url.pathname.match(/^\/api\/sites\/([^/]+)(?:\/(check))?$/);
  if (m) {
    const id = decodeURIComponent(m[1]);
    const data = load();
    const site = data.sites.find((s) => s.id === id);
    if (!site) return json(res, 404, { error: 'no such site' });
    if (req.method === 'DELETE') { Sites.removeSite(data, id); save(data); return json(res, 200, { ok: true }); }
    if (req.method === 'PATCH') {
      const b = await body(req);
      if (typeof b.name === 'string' && b.name.trim()) site.name = b.name.trim().slice(0, 60);
      if (b.intervalMinutes !== undefined) site.intervalMinutes = Math.min(10080, Math.max(300, Number(b.intervalMinutes) || 300));
      if (typeof b.enabled === 'boolean') site.enabled = b.enabled;
      if (typeof b.deep === 'boolean') site.deep = b.deep;
      if (typeof b.url === 'string' && /^https?:\/\//i.test(b.url)) site.url = b.url.trim();
      save(data);
      return json(res, 200, { ok: true, site });
    }
    if (req.method === 'POST' && m[2] === 'check') {
      const b = await body(req);
      try {
        const result = await Sites.checkSite(site, b.refresh ? { refreshVariants: true, perRun: 10 } : {});
        saveOne(site);
        return json(res, 200, { ok: true, via: result.via, count: result.count, changed: result.changed, message: Sites.changeMessage(site, result) });
      } catch (e) {
        site.error = String(e.message || e);
        site.lastChecked = Date.now();
        site.retryAt = Date.now() + 10 * 60000;
        save(data);
        return json(res, 200, { ok: false, error: site.error });
      }
    }
  }

  return json(res, 404, { error: 'not found' });
});

const MANIFEST = {
  name: 'SiteSentry',
  short_name: 'Sentry',
  description: 'Watch shops for new items, sizes and stock.',
  start_url: '/',
  scope: '/',
  display: 'standalone',
  background_color: '#0b0f19',
  theme_color: '#0b0f19',
  icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
};

const SW = `self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
// The app is a live dashboard: never serve a cached API response, only keep the shell usable offline.
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.pathname.startsWith('/api/')) return;
  event.respondWith(fetch(event.request).catch(() => caches.match(event.request)));
});`;

const ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#0b0f19"/><circle cx="32" cy="32" r="16" fill="none" stroke="#7289da" stroke-width="3"/><circle cx="32" cy="32" r="5" fill="#54b689"/><path d="M32 8v8M32 48v8M8 32h8M48 32h8" stroke="#7289da" stroke-width="3" stroke-linecap="round"/></svg>`;

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>SiteSentry</title><link rel="manifest" href="/manifest.webmanifest"><link rel="icon" href="/icon.svg"><meta name="theme-color" content="#0b0f19">
<style>
:root{--bg:#0b0f19;--panel:#141a26;--line:#232c3d;--text:#e6ebf5;--muted:#8b93b0;--brand:#7289da}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.5 system-ui,sans-serif}
header{display:flex;align-items:center;gap:10px;padding:14px 18px;border-bottom:1px solid var(--line);background:var(--panel)}
h1{font-size:16px;margin:0}main{padding:18px;max-width:1100px;margin:0 auto}
.card{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:14px;margin-bottom:14px}
input,button,select{font:inherit}input{background:#0d1421;border:1px solid var(--line);color:var(--text);padding:8px 10px;border-radius:8px;width:100%}
.row{display:grid;grid-template-columns:2fr 1fr auto;gap:8px;align-items:end}
button{background:var(--brand);color:#0b0f19;border:0;border-radius:8px;padding:8px 12px;font-weight:600;cursor:pointer}
button.ghost{background:transparent;color:var(--text);border:1px solid var(--line)}
button:disabled{opacity:.5;cursor:default}
.site{border-top:1px solid var(--line);padding:12px 0}.site:first-child{border-top:0}
.site h3{margin:0 0 4px;font-size:15px}.muted{color:var(--muted);font-size:12px}
.err{color:#e0a44a}.ok{color:#54b689}
.v{display:inline-block;border:1px solid var(--line);border-radius:999px;padding:2px 8px;margin:3px 4px 0 0;font-size:12px}
.v b{color:var(--muted);font-weight:600;margin-right:4px}
.soldout{opacity:.55;text-decoration:line-through}
.prod{margin-top:8px}
</style></head><body>
<header><h1>🛰 SiteSentry</h1><span class="muted" id="count"></span></header>
<main>
  <div class="card">
    <div class="row">
      <div><label class="muted">Shop or category URL</label><input id="url" placeholder="https://shop.example/collection"></div>
      <div><label class="muted">Name</label><input id="name" placeholder="Example"></div>
      <div><button title="start watching this URL on its interval" onclick="add()">Track</button></div>
    </div>
    <div style="margin-top:10px;display:flex;gap:8px;align-items:center">
      <button class="ghost" title="ask the shop what sections it has (Shopify, WooCommerce, page links, facets)" onclick="discover()">Find categories</button>
      <span class="muted" id="msg"></span>
    </div>
    <div id="disc"></div>
  </div>
  <div class="card" id="sites"></div>
</main>
<script>
const api = async (p, o) => { const r = await fetch(p, o ? { headers: { 'content-type': 'application/json' }, ...o } : {}); const j = await r.json(); if (!r.ok) throw new Error(j.error || r.status); return j; };
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const when = (t) => t ? new Date(t).toLocaleString() : 'never';

async function load() {
  const sites = await api('/api/sites');
  document.getElementById('count').textContent = sites.length + ' tracked';
  document.getElementById('sites').innerHTML = sites.length ? sites.map((s) => \`
    <div class="site">
      <h3>\${esc(s.name)} \${s.facet ? '<span class="v"><b>facet</b>' + esc(s.facet) + '</span>' : ''}</h3>
      <div class="muted">\${esc(s.url)}</div>
      <div class="muted">\${s.count} items · \${s.ladders} with sizes · \${s.outOfStock} out of stock · checked \${when(s.lastChecked)}</div>
      \${s.error ? '<div class="err">' + esc(s.error) + '</div>' : '<div class="ok">ok</div>'}
      \${(s.products || []).map((p) => \`<div class="prod">\${p.url ? '<a href="' + esc(p.url) + '" target="_blank" style="color:inherit">' + esc(p.name) + '</a>' : esc(p.name)}
        \${p.facets.map((f) => '<span class="v"><b>shelf</b>' + esc(f) + '</span>').join('')}
        \${p.stock === 'out' ? '<span class="v soldout">out of stock</span>' : ''}
        \${(p.variants || []).map((v) => '<span class="v' + (v.soldOut ? ' soldout' : '') + '"><b>' + esc(v.label) + '</b>' + esc(v.price) + '</span>').join('') || '<span class="v"><b>price</b>' + esc(p.price || '—') + '</span>'}
      </div>\`).join('')}
      \${diffBlock(s)}
      <div style="margin-top:8px;display:flex;gap:6px;flex-wrap:wrap;align-items:center">
        <button class="ghost" onclick="check('\${esc(s.id)}', false)" title="read the page now, using the cached size ladders">check</button>
        <button class="ghost" onclick="check('\${esc(s.id)}', true)" title="re-read every product page for sizes and stock, ignoring the 6 h cache">sizes</button>
        <input type="number" value="\${s.intervalMinutes || 300}" min="300" style="max-width:100px" title="minutes between checks"
               onchange="patch('\${esc(s.id)}', { intervalMinutes: Number(this.value) })">
        <button class="ghost" title="pause or resume this site" onclick="patch('\${esc(s.id)}', { enabled: !\${s.enabled !== false} })">\${s.enabled === false ? 'resume' : 'pause'}</button>
        <button class="ghost" title="stop watching this site and delete its history" onclick="del('\${esc(s.id)}')">remove</button>
      </div>
    </div>\`).join('') : '<span class="muted">nothing tracked yet</span>';
}

async function add() {
  const url = document.getElementById('url').value.trim();
  const name = document.getElementById('name').value.trim();
  if (!url) return setMsg('URL required', true);
  try { await api('/api/sites', { method: 'POST', body: JSON.stringify({ url, name, intervalMinutes: Number(document.getElementById('every').value) || 300 }) }); document.getElementById('url').value = ''; document.getElementById('name').value = ''; setMsg('tracked'); await load(); }
  catch (e) { setMsg(e.message, true); }
}
async function discover() {
  const url = document.getElementById('url').value.trim();
  if (!url) return setMsg('paste a URL first', true);
  setMsg('looking…');
  try {
    const r = await api('/api/discover', { method: 'POST', body: JSON.stringify({ url }) });
    setMsg(r.categories.length + ' found (' + r.via + ')');
    DISC = r.categories || [];
    document.getElementById('disc').innerHTML = DISC.length ? '<div style="margin-top:8px">' + DISC.slice(0, 40).map((c, i) => \`<label style="display:flex;gap:8px;align-items:center;margin:4px 0">
      <input id="dn\${i}" value="\${esc(c.name)}" style="max-width:260px">
      <span class="muted">\${c.count ?? ''} \${esc(c.url.replace(/^https?:\\/\\/[^/]+/, ''))}</span>
      <button class="ghost" title="track this category as its own site" onclick="addOne(\${i})">add</button></label>\`).join('') + '</div>' : '';
  } catch (e) { setMsg(e.message, true); }
}
// Each category has its own URL; using the input box tracked the pasted page under a category name.
let DISC = [];
async function addOne(i) {
  const c = DISC[i];
  if (!c) return setMsg('category not loaded', true);
  const name = (document.getElementById('dn' + i) || {}).value || c.name;
  try {
    await api('/api/sites', { method: 'POST', body: JSON.stringify({ url: c.url, name, facet: c.facet || null, intervalMinutes: Number(document.getElementById('every').value) || 300 }) });
    setMsg('added ' + name);
    await load();
  } catch (e) { setMsg(e.message, true); }
}
function diffBlock(s) {
  const d = s.lastDiff;
  if (!d) return '';
  const rows = [];
  for (const p of (d.added || []).slice(0, 6)) rows.push(\`<div class="ok">+ \${esc(p.name)}\${p.price ? ' — ' + esc(p.price) : ''}</div>\`);
  for (const p of (d.removed || []).slice(0, 6)) rows.push(\`<div class="err">− \${esc(p.name)}</div>\`);
  for (const p of (d.updated || []).slice(0, 6)) rows.push(\`<div class="muted">\${esc(p.name)}: \${esc(p.oldPrice || '')} → \${esc(p.newPrice || '')}</div>\`);
  for (const p of (d.renamed || []).slice(0, 6)) rows.push(\`<div class="muted">✏ \${esc(p.was || '')} → \${esc(p.name)}</div>\`);
  if (!rows.length) return '';
  return \`<details style="margin-top:6px"><summary class="muted">changes · \${(d.added||[]).length} new · \${(d.removed||[]).length} gone · \${(d.updated||[]).length} price</summary>
    <div style="margin-top:4px;font-size:12px">\${rows.join('')}</div></details>\`;
}

async function patch(id, body) {
  try { await api('/api/sites/' + id, { method: 'PATCH', body: JSON.stringify(body) }); setMsg('saved'); await load(); }
  catch (e) { setMsg(e.message, true); }
}

async function check(id, refresh) {
  setMsg(refresh ? 're-reading sizes…' : 'checking…');
  try { const r = await api('/api/sites/' + id + '/check', { method: 'POST', body: JSON.stringify({ refresh: !!refresh }) }); setMsg(r.ok ? r.count + ' items' : r.error, !r.ok); await load(); }
  catch (e) { setMsg(e.message, true); }
}
async function del(id) { if (!confirm('remove ' + id + '?')) return; await api('/api/sites/' + id, { method: 'DELETE' }); await load(); }
function setMsg(t, bad) { const el = document.getElementById('msg'); el.textContent = t; el.className = bad ? 'err' : 'muted'; }
load();
// the page loads once and never changed before: a watcher dashboard that shows yesterday's state is useless
setInterval(() => { load().catch(() => {}); }, 60000);
</script>
<script>if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});</script>
</body></html>`;

server.listen(PORT, HOST, () => {
  // start watching unless explicitly disabled: a dashboard that never checks is a list of URLs
  if (process.env.SITESENTRY_WATCH !== '0') {
    setInterval(() => { watchOnce().catch((e) => console.error('watch:', e.message)); }, WATCH_MS);
    watchOnce().catch(() => {});
  }
  const chans = channels();
  const shown = HOST === '0.0.0.0' ? '127.0.0.1' : HOST;
  // print the token, not an empty `?token=` — the point of the link is that it logs you in
  const link = `http://${shown}:${PORT}${TOKEN ? `/?token=${encodeURIComponent(TOKEN)}` : ''}`;
  console.log(`SiteSentry dashboard: ${link}${TOKEN ? ' (token required)' : ''}`);
  console.log(`watching every ${Math.round(WATCH_MS / 1000)}s${chans.length ? ' · alerts: ' + chans.join(', ') : ' · no alert channel configured'}`);
  if (process.argv.includes('--open')) {
    const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open';
    import('node:child_process').then(({ spawn }) => {
      try { spawn(opener, [link], { detached: true, stdio: 'ignore', shell: process.platform === 'win32' }).unref(); } catch {}
    });
  }
});
