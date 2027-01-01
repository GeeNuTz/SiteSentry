#!/usr/bin/env node
// SiteSentry — dashboard + watcher in one process.
//
//   node serve.mjs              http://127.0.0.1:8789, checks due sites every 30 s
//   node serve.mjs --open       and open the browser
//   SITESENTRY_HOST=0.0.0.0 SITESENTRY_TOKEN=secret node serve.mjs     reachable on the LAN
//   SITESENTRY_NO_WATCH=1 node serve.mjs                              dashboard only
//
// No build step, no framework: the UI is a string in this file, the API is JSON over http.
// Engine: lib/ (identical to the Miss Delta bot). Runtime: runner.mjs.
import http from 'node:http';
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { Sites, FILE, DATA, runSiteCheck, startWatching, notifyConfigured, telegramSettings, saveTelegramSettings, sendTelegram } from './runner.mjs';

const PORT = Number(process.env.SITESENTRY_PORT) || 8789;
const HOST = process.env.SITESENTRY_HOST || '127.0.0.1';
const TOKEN = process.env.SITESENTRY_TOKEN || '';
const WATCH = process.env.SITESENTRY_NO_WATCH !== '1';
const VERSION = (() => { try { return JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version; } catch { return '?'; } })();

const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
const body = (req) => new Promise((resolve) => { let b = ''; req.on('data', (c) => { b += c; if (b.length > 2e6) req.destroy(); }); req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch { resolve({}); } }); });

// ---------------------------------------------------------------- request guard (same as the bot)
// 1.5 had none: any web page open in the browser could POST here (text/plain bodies were parsed as
// JSON), add or delete sites, and DNS rebinding let a page read the API. With SITESENTRY_HOST=0.0.0.0
// /api/discover was also an open fetch proxy into the LAN.
function isPrivateHost(hostHeader) {
  const h = String(hostHeader || '').toLowerCase().replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  if (!h) return false;
  if (h === 'localhost' || h === '::1' || /^127\./.test(h)) return true;
  if (/^10\./.test(h) || /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^169\.254\./.test(h)) return true;
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h)) return true;
  if (/^f[cd][0-9a-f]{2}:/.test(h) || /^fe80:/.test(h)) return true;
  return /\.local$|\.ts\.net$|\.lan$|\.home$/.test(h);
}
function guard(req) {
  const hostHeader = String(req.headers.host || '');
  const hostOnly = hostHeader.toLowerCase().replace(/:\d+$/, '');
  const extra = String(process.env.SITESENTRY_ALLOWED_HOSTS || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  if (!isPrivateHost(hostHeader) && !extra.includes(hostOnly)) return [403, `unknown host "${hostOnly}" (add it to SITESENTRY_ALLOWED_HOSTS if this is yours)`];
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const origin = req.headers.origin;
    if (origin) { let oh = ''; try { oh = new URL(origin).host.toLowerCase(); } catch { /* junk */ } if (oh !== hostHeader.toLowerCase()) return [403, 'cross-site request refused']; }
    if (req.headers['sec-fetch-site'] === 'cross-site') return [403, 'cross-site request refused'];
    if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) return [415, 'send JSON (content-type: application/json)'];
  }
  return null;
}

// Releases are tagged vX.Y.Z on GitHub (SITESENTRY_REPO, default GeeNuTz/SiteSentry). Checked at most
// once an hour; no network just says "could not check".
const REPO = process.env.SITESENTRY_REPO || 'GeeNuTz/SiteSentry';
let updateCache = { at: 0, value: null };
const newer = (a, b) => { const p = (v) => String(v).replace(/^v/, '').split('.').map((x) => parseInt(x, 10) || 0); const [x, y] = [p(a), p(b)]; for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); } return false; };
async function checkUpdates(force = false) {
  if (!force && updateCache.value && Date.now() - updateCache.at < 3600e3) return updateCache.value;
  let value;
  try {
    const r = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { 'user-agent': 'sitesentry', accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(10000) });
    if (r.status === 404) value = { current: VERSION, repo: REPO, error: 'no release published yet' };
    else if (!r.ok) value = { current: VERSION, repo: REPO, error: `GitHub answered ${r.status}` };
    else {
      const j = await r.json();
      const latest = String(j.tag_name || '').replace(/^v/, '');
      value = { current: VERSION, latest, repo: REPO, available: newer(latest, VERSION), url: j.html_url, notes: String(j.body || '').slice(0, 1500),
        assets: (j.assets || []).map((a) => ({ name: a.name, url: a.browser_download_url })) };
    }
  } catch (e) { value = { current: VERSION, repo: REPO, error: `could not reach GitHub (${e.message})` }; }
  updateCache = { at: Date.now(), value };
  return value;
}

// Every change to the site list is logged with a timestamp (1.9.8): a cleanup and a data loss must
// not look the same in the log.
function siteLog(action, site, detail = '') {
  if (!site) return;
  console.log(`${new Date().toISOString()} site ${action} (dashboard): ${site.name} [${site.id}]${site.shortcut ? ` /${site.shortcut}` : ''}${detail ? ` — ${detail}` : ''}`);
}

// What the dashboard needs to render one site.
function summarise(site) {
  const items = site.products || [];
  return {
    id: site.id, name: site.name, url: site.url, shortcut: site.shortcut || null, enabled: site.enabled !== false,
    intervalMinutes: site.intervalMinutes, count: items.length,
    ladders: items.filter((p) => (p.variants || []).length).length,
    outOfStock: items.filter((p) => Sites.stockOf(p) === 'out').length,
    lastChecked: site.lastChecked || 0, retryAt: site.retryAt || 0, lastChange: site.lastChange || 0,
    lastDiff: site.lastDiff || null, error: site.error || null, facet: site.facet || null, auth: site.auth || null, via: site.via || null, deep: site.deep !== false,
    products: items.slice(0, 200).map((p) => ({
      // one stock verdict shared with the bot (lib/stock.cjs): a size without a stated flag is unknown, never "in stock"
      name: p.name, price: p.price, url: p.url || null, stock: Sites.stockOf(p), facets: p.facets || [], left: p.left ?? null,
      variants: (p.variants || []).slice(0, 12).map((v) => ({ label: v.label, price: v.price, soldOut: typeof v.soldOut === 'boolean' ? v.soldOut : null, left: v.left ?? null })),
      variantsError: p.variantsError || null,
    })),
  };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const blocked = guard(req);
  if (blocked) return json(res, blocked[0], { error: blocked[1] });

  // The page and its assets never needed the token (they hold no data). 1.5 demanded it for "/"
  // too, so with SITESENTRY_TOKEN set the dashboard could not even load.
  if (url.pathname === '/manifest.webmanifest') { res.writeHead(200, { 'content-type': 'application/manifest+json', 'cache-control': 'no-store' }); return res.end(JSON.stringify(MANIFEST)); }
  if (url.pathname === '/sw.js') { res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' }); return res.end(SW); }
  if (url.pathname === '/icon.svg') { res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'max-age=86400' }); return res.end(ICON); }
  if (url.pathname === '/' && req.method === 'GET') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); return res.end(PAGE); }
  if (!url.pathname.startsWith('/api/')) return json(res, 404, { error: 'not found' });
  if (TOKEN && req.headers['x-sitesentry-token'] !== TOKEN) return json(res, 401, { error: 'token required' });

  try {
    if (url.pathname === '/api/status' && req.method === 'GET') {
      return json(res, 200, { version: VERSION, watching: WATCH, telegram: notifyConfigured(), sites: Sites.loadSites(FILE).sites.length });
    }
    // ---------------- settings: optional Telegram alerts (SiteSentry works without them)
    if (url.pathname === '/api/settings' && req.method === 'GET') {
      const t = telegramSettings();
      return json(res, 200, { telegram: { on: notifyConfigured(), token: t.token ? t.token.split(':')[0] + ':…' + t.token.slice(-4) : '', chat: t.chat, tokenFromEnv: t.tokenFromEnv, chatFromEnv: t.chatFromEnv }, data: DATA, version: VERSION });
    }
    if (url.pathname === '/api/settings' && req.method === 'POST') {
      const b = await body(req);
      const patch = {};
      if (typeof b.botToken === 'string') {
        const t = b.botToken.trim();
        if (t && !/^\d{5,}:[A-Za-z0-9_-]{30,}$/.test(t)) return json(res, 400, { error: 'that does not look like a bot token (123456:ABC…) — get one from @BotFather' });
        patch.botToken = t;
      }
      if (typeof b.chatId === 'string') {
        const c = b.chatId.trim();
        if (c && !/^-?\d{3,20}$/.test(c) && !/^@\w{4,}$/.test(c)) return json(res, 400, { error: 'chat id is a number (123456789, -1001234567890) or @channelname' });
        patch.chatId = c;
      }
      saveTelegramSettings(patch);
      return json(res, 200, { ok: true, on: notifyConfigured() });
    }
    if (url.pathname === '/api/settings/test' && req.method === 'POST') {
      if (!notifyConfigured()) return json(res, 400, { error: 'set a bot token and a chat first' });
      const ok = await sendTelegram('🛰 <b>SiteSentry</b> test — alerts will arrive here.');
      return ok ? json(res, 200, { ok: true }) : json(res, 400, { error: 'Telegram refused it — check the token, and that the bot was started in (or added to) that chat' });
    }
    // ---------------- site logins (shops behind a login, e.g. gbox.example). Same file and shape as the bot's
    // .auth.json; it lives in the data folder (SITES_AUTH_FILE), mode 600, and passwords never come back.
    if (url.pathname === '/api/logins') {
      const file = process.env.SITES_AUTH_FILE;
      const read = () => { try { return JSON.parse(readFileSync(file, 'utf8')) || {}; } catch { return {}; } };
      const write = (d) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file + '.tmp', JSON.stringify(d, null, 2) + '\n', { mode: 0o600 }); renameSync(file + '.tmp', file); };
      if (req.method === 'GET') {
        return json(res, 200, { logins: Object.entries(read()).filter(([k, v]) => !k.startsWith('_') && v && v.username)
          .map(([k, v]) => ({ name: k, username: v.username, loginUrl: v.loginUrl || '', hasPassword: !!v.password })) });
      }
      const b = await body(req);
      const name = String(b.name || '').trim().toLowerCase();
      if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(name)) return json(res, 400, { error: 'name: letters, digits, - and _ (e.g. gbox)' });
      const d = read();
      if (req.method === 'DELETE') { delete d[name]; write(d); return json(res, 200, { ok: true }); }
      if (req.method === 'POST') {
        const prev = d[name] || {};
        const loginUrl = String(b.loginUrl || prev.loginUrl || '').trim();
        if (!/^https?:\/\//i.test(loginUrl)) return json(res, 400, { error: 'login page must be a link, e.g. https://gbox.example/mein-konto/' });
        const username = String(b.username || prev.username || '').trim();
        const password = String(b.password || '') || prev.password || '';
        if (!username || !password) return json(res, 400, { error: 'username and password are required' });
        d[name] = { username, password, loginUrl };
        write(d);
        return json(res, 200, { ok: true });
      }
    }

    // ---------------- updates: is there a newer release on GitHub?
    if (url.pathname === '/api/updates' && req.method === 'GET') return json(res, 200, await checkUpdates(url.searchParams.get('force') === '1'));

    if (url.pathname === '/api/sites' && req.method === 'GET') return json(res, 200, Sites.loadSites(FILE).sites.map(summarise));

    if (url.pathname === '/api/tree' && req.method === 'POST') {
      const b = await body(req);
      const target = String(b.url || '').trim();
      if (!/^https?:\/\//i.test(target)) return json(res, 400, { error: 'url must start with http:// or https://' });
      // Shops behind a login (gbox.example) are scanned logged in: the login picked in the form, or the
      // saved one whose login page is on this shop. A login wall without one is said as such.
      const { profileForUrl } = await import('./lib/auth.mjs');
      const auth = b.auth === '' ? null : (b.auth || profileForUrl(target));
      const loginError = (e) => e && (e.code === 'LOGIN_REQUIRED' || e.code === 'LOGIN_FAILED');
      try {
        const shop = await Sites.discoverShopTree(target, { prefix: b.prefix || undefined, auth });
        const count = (list) => list.reduce((n, x) => n + (x.url ? 1 : 0) + count(x.children || []), 0);
        if (count(shop.nodes) >= 2) return json(res, 200, { kind: 'menu', ...shop, auth });
      } catch (e) {
        if (loginError(e)) return json(res, 422, { error: e.message, needsLogin: e.code, auth });
        console.error(`menu scan failed: ${e.message}`);
      }
      try {
        const crawl = await Sites.discoverTree(target, { maxDepth: b.maxDepth, auth });
        // 1.9.2: crawled pages get the menu scan's names, shortcuts and languages (no "J'en profite →" sites)
        const shop = await Sites.shopFromCrawl(crawl, target, { prefix: b.prefix || undefined });
        if (shop.nodes.length) return json(res, 200, { kind: 'menu', ...shop, auth });
        return json(res, 200, { kind: 'crawl', ...crawl, auth });
      } catch (e) {
        if (loginError(e)) return json(res, 422, { error: e.message, needsLogin: e.code, auth });
        throw e;
      }
    }

    if (url.pathname === '/api/sites' && req.method === 'POST') {
      const b = await body(req);
      const data = Sites.loadSites(FILE);
      // limegrove.example/x and www.limegrove.example/x/ are one page: tracking it twice sends every alert twice
      const key = (u) => { try { const x = new URL(String(u || '').trim()); return x.host.replace(/^www\./, '') + x.pathname.replace(/\/+$/, '') + x.search; } catch { return String(u || ''); } };
      if (!b.facet && !b.allowDuplicate) {
        const dup = data.sites.find((x) => !x.facet && key(x.url) === key(b.url));
        if (dup) return json(res, 409, { error: 'already tracked as “' + dup.name + '”' + (dup.shortcut ? ' (/' + dup.shortcut + ')' : '') });
      }
      Sites.addSite(data, {
        url: String(b.url || ''), name: String(b.name || b.url || ''), intervalMinutes: Number(b.intervalMinutes) || 300,
        facet: b.facet ? String(b.facet) : null, shortcut: b.shortcut ? String(b.shortcut) : null,
        category: b.category || null, qualifier: b.qualifier || null,
        auth: b.auth ? String(b.auth) : null,
      });
      Sites.saveSites(FILE, data);
      const added = data.sites[data.sites.length - 1];
      // a page removed in the last 30 days comes back with its items, stock memory and history
      const restored = !!(added && added.restoredAt && Date.now() - added.restoredAt < 5000);
      siteLog(restored ? 'restored' : 'added', added, restored ? `with ${(added.products || []).length} remembered item(s), removed ${Math.round((added.removedFor || 0) / 3600e3)} h ago` : '');
      return json(res, 200, { ok: true, restored, site: summarise(added) });
    }

    // recently removed sites: kept 30 days with their products and history (1.9.8)
    if (url.pathname === '/api/sites/removed') {
      const data = Sites.loadSites(FILE);
      const view = () => Sites.removedSites(data).map((r) => ({
        id: r.id, name: r.name, url: r.url, shortcut: r.shortcut || null, facet: r.facet || null, auth: r.auth || null,
        items: (r.products || []).length, removedAt: r.removedAt, lastChecked: r.lastChecked || 0,
      }));
      if (req.method === 'GET') return json(res, 200, { removed: view() });
      const b = await body(req);
      const match = (r) => Sites.pageKey(r.url) === Sites.pageKey(b.url) && (r.facet || null) === (b.facet || null);
      const hit = (data.removed || []).find(match);
      if (!hit) return json(res, 404, { error: 'not in the recently removed list' });
      if (req.method === 'POST') {
        Sites.addSite(data, { url: hit.url, name: hit.name, shortcut: hit.shortcut, facet: hit.facet, auth: hit.auth, intervalMinutes: hit.intervalMinutes, chatId: hit.chatId });
        Sites.saveSites(FILE, data);
        const back = data.sites[data.sites.length - 1];
        siteLog('restored', back, `with ${(back.products || []).length} remembered item(s)`);
        return json(res, 200, { ok: true, site: summarise(back) });
      }
      if (req.method === 'DELETE') {
        data.removed = (data.removed || []).filter((r) => !match(r));
        Sites.saveSites(FILE, data);
        siteLog('forgotten', hit, 'its remembered items are deleted');
        return json(res, 200, { ok: true, removed: view() });
      }
    }

    const m = url.pathname.match(/^\/api\/sites\/([^/]+)(?:\/(check))?$/);
    if (m) {
      const id = decodeURIComponent(m[1]);
      if (req.method === 'POST' && m[2] === 'check') {
        const b = await body(req);
        const r = await runSiteCheck(id, b.refresh ? { refreshVariants: true, perRun: 10 } : {});
        if (r.paused) return json(res, 409, { error: 'paused — resume it first; a paused shop is never contacted' });
        if (r.busy) return json(res, 409, { error: 'already being checked' });
        if (!r.site) return json(res, 404, { error: 'no such site' });
        return json(res, 200, { ok: !r.result.error, ...r.result, alerted: r.alerted });
      }
      const data = Sites.loadSites(FILE);
      const site = data.sites.find((s) => s.id === id);
      if (!site) return json(res, 404, { error: 'no such site' });
      if (req.method === 'DELETE') { Sites.removeSite(data, id); Sites.saveSites(FILE, data); siteLog('removed', site); return json(res, 200, { ok: true }); }
      if (req.method === 'PATCH') {
        const b = await body(req);
        const before = { name: site.name, intervalMinutes: site.intervalMinutes, enabled: site.enabled, deep: site.deep };
        if (typeof b.enabled === 'boolean') site.enabled = b.enabled;
        if (b.intervalMinutes !== undefined) site.intervalMinutes = Math.min(10080, Math.max(Sites.MIN_INTERVAL_MINUTES, Number(b.intervalMinutes) || Sites.MIN_INTERVAL_MINUTES));
        if (typeof b.name === 'string' && b.name.trim()) site.name = b.name.trim().slice(0, 80);
        if (typeof b.deep === 'boolean') site.deep = b.deep;
        Sites.saveSites(FILE, data);
        const changed = Object.keys(before).filter((k) => before[k] !== site[k]).map((k) => `${k} ${JSON.stringify(before[k])} → ${JSON.stringify(site[k])}`);
        if (changed.length) siteLog(b.enabled === false && before.enabled !== false ? 'paused' : b.enabled === true && before.enabled === false ? 'resumed' : 'edited', site, changed.join(', '));
        return json(res, 200, { ok: true, site: summarise(site) });
      }
    }
    return json(res, 404, { error: 'not found' });
  } catch (e) {
    return json(res, e.code === 'SITES_CORRUPT' ? 500 : 400, { error: String(e.message || e) });
  }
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


const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>SiteSentry</title><link rel="manifest" href="/manifest.webmanifest"><link rel="icon" href="/icon.svg"><meta name="theme-color" content="#0b0f19">
<style>
:root{--bg:#0b0f19;--panel:#141a26;--line:#232c3d;--text:#e6ebf5;--muted:#8b93b0;--brand:#7289da;--ok:#54b689;--warn:#e0a44a;--bad:#e06c75}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.5 system-ui,sans-serif}
header{display:flex;align-items:center;gap:10px;padding:14px 16px;border-bottom:1px solid var(--line);background:var(--panel);position:sticky;top:0;z-index:2}
h1{font-size:16px;margin:0}main{padding:16px;max-width:1100px;margin:0 auto}
.card{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:14px;margin-bottom:14px}
input,button,select{font:inherit}input{background:#0d1421;border:1px solid var(--line);color:var(--text);padding:8px 10px;border-radius:8px;width:100%}
.row{display:flex;gap:8px;flex-wrap:wrap;align-items:end}.row>div{flex:1;min-width:160px}
button{background:var(--brand);color:#0b0f19;border:0;border-radius:8px;padding:8px 12px;font-weight:600;cursor:pointer}
button.ghost{background:transparent;color:var(--text);border:1px solid var(--line)}button:disabled{opacity:.5;cursor:default}
.site{border-top:1px solid var(--line);padding:12px 0}.site:first-child{border-top:0}
.site h3{margin:0 0 2px;font-size:15px;display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.muted{color:var(--muted);font-size:12px}.err{color:var(--warn)}.ok{color:var(--ok)}.bad{color:var(--bad)}
.v{display:inline-block;border:1px solid var(--line);border-radius:999px;padding:2px 8px;margin:3px 4px 0 0;font-size:12px}
.v b{color:var(--muted);font-weight:600;margin-right:4px}.soldout{color:#ff5c5c;text-decoration:line-through;border-color:#ff5c5c66}.soldout b{color:#ff5c5c}.stock-out{color:#ff5c5c;border-color:#ff5c5c;background:#ff5c5c1f}
code{background:#0d1421;border:1px solid var(--line);border-radius:6px;padding:1px 6px;font-size:12px}
details summary{cursor:pointer;color:var(--muted);margin-top:6px}.prod{margin-top:6px}
.tree .kids{margin-left:16px;border-left:1px solid var(--line);padding-left:10px}
.tree.folded .kids{display:none}
.tree .tnode.off{display:none}
.tree .ttools{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:6px}
.tree .ttools input#tq{flex:1 1 220px}
.tree .ttools button{width:auto}
.tree .tlangs{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin:4px 0}
.tree .lchip{display:inline-flex;gap:5px;align-items:center;border:1px solid var(--line);border-radius:99px;padding:3px 10px;cursor:pointer}
.tree .ltag{font:600 10px ui-monospace,monospace;border:1px solid var(--line);border-radius:4px;padding:0 4px;color:var(--muted)}
.tree .ttag{font-size:11px;color:var(--green, #3fb950)}
.tree label{display:flex;gap:8px;align-items:flex-start;padding:4px 0}.tree input{width:auto;margin-top:3px}
.change{background:#0d1421;border:1px solid var(--line);border-radius:8px;padding:8px 10px;margin-top:6px;font-size:13px}
#toast{position:fixed;bottom:16px;left:16px;right:16px;max-width:520px;margin:auto;background:var(--panel);border:1px solid var(--line);border-left:4px solid var(--brand);border-radius:8px;padding:10px 12px;display:none;z-index:5}
a{color:inherit}
</style></head><body>
<header><h1>🛰 SiteSentry</h1><span class="muted" id="status"></span></header>
<main>
  <div class="card">
    <b>Add a shop</b>
    <p class="muted" style="margin:4px 0 10px">Paste the shop's address. SiteSentry reads its own menu and category filter buttons (plus Shopify collections or WooCommerce
      categories) and shows the categories as a tree, named the same way everywhere: <b>Shop A Δ-9 (fleurs)</b>. A ticked category
      already covers everything under it. Shops behind a login (gbox.example) are scanned and checked with their saved login, from
      <b>Settings → Site logins</b>. Nothing is tracked until you press Track.</p>
    <div class="row">
      <div style="flex:3"><input id="url" placeholder="https://shop.example/"></div>
      <div style="flex:0 0 auto"><select id="tree-auth" title="shops behind a login are scanned, and checked, with this saved login; automatic = the login saved for this shop"><option value="">login: automatic</option><option value="-">no login</option></select></div>
      <div style="flex:0 0 auto"><button onclick="scan()">Scan the shop</button></div>
      <div style="flex:0 0 auto"><button class="ghost" onclick="addPlain()" title="track exactly this page">Track this page</button></div>
    </div>
    <div class="muted" id="msg" style="margin-top:8px"></div>
    <div id="tree" class="tree"></div>
  </div>
  <div class="card" id="sites"></div>
  <details class="card" id="removed-card" style="display:none">
    <summary style="cursor:pointer"><b>🕘 Recently removed</b> <span class="muted" id="removed-count"></span> <span class="muted">— kept 30 days with their items, stock and history</span></summary>
    <div class="muted" style="margin:8px 0">Scan the shop and tick the same page again, and it comes back as if it was never removed: same name and command, its items, sold-out memory and login. Restore does the same in one click. Forget deletes the memory.</div>
    <div id="removed-list"></div>
  </details>
  <details class="card" id="settings-card" ontoggle="if(this.open){loadSettings();loadUpdates(false)}">
    <summary style="cursor:pointer"><b>Settings</b> <span class="muted">— optional Telegram alerts, updates, data folder</span></summary>
    <div style="margin-top:12px">
      <b>Telegram alerts</b> <span class="muted">— optional. Without them, changes still show here.</span>
      <div class="muted" id="tg-status" style="margin:6px 0 10px">—</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:end">
        <div style="flex:3 1 260px"><label class="muted">Bot token (from @BotFather; empty + save = off)</label><input id="tg-token" type="password" autocomplete="off" placeholder="123456789:AA…"></div>
        <div style="flex:2 1 200px"><label class="muted">Chat id or @channel</label><input id="tg-chat" placeholder="111222333"></div>
        <button onclick="saveTg()">Save</button>
        <button class="ghost" onclick="testTg()">Send a test</button>
      </div>
      <details style="margin-top:8px"><summary class="muted" style="cursor:pointer">How to set it up</summary>
        <ol class="muted" style="font-size:13px">
          <li>In Telegram open <b>@BotFather</b>, send <code>/newbot</code>, copy the token. You can also reuse your Miss Delta bot's token.</li>
          <li>Send your bot <code>/start</code> (or add it to a group or channel). Your own chat id: send <code>/start</code> to <b>@userinfobot</b>.</li>
          <li>Save both here and press <b>Send a test</b>.</li>
        </ol>
        <p class="muted" style="font-size:13px">Saved in <code>config.json</code> in the data folder, readable by your user only. <code>SITESENTRY_BOT_TOKEN</code> / <code>SITESENTRY_CHAT_ID</code> in the environment win over this panel.</p>
      </details>
      <div style="margin-top:16px"><b>Site logins</b> <span class="muted">— for shops behind a login, e.g. gbox.example</span>
        <div id="logins" class="muted" style="margin:6px 0">—</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:end">
          <div style="flex:1 1 120px"><label class="muted">Name</label><input id="lg-name" placeholder="gbox"></div>
          <div style="flex:2 1 160px"><label class="muted">Username / email</label><input id="lg-user" autocomplete="off"></div>
          <div style="flex:2 1 160px"><label class="muted">Password (empty = keep)</label><input id="lg-pass" type="password" autocomplete="new-password"></div>
          <div style="flex:3 1 220px"><label class="muted">Login page</label><input id="lg-url" placeholder="https://gbox.example/mein-konto/"></div>
          <button onclick="saveLogin()">Save login</button>
        </div>
        <p class="muted" style="font-size:12px">Saved in <code>.auth.json</code> in the data folder, readable by your user only; passwords are never shown again. The login page must be on the shop — that is how a scan finds it automatically.</p>
      </div>
      <div style="margin-top:16px"><b>Updates</b> <div class="muted" id="upd" style="margin-top:4px">—</div>
        <button class="ghost" style="margin-top:6px" onclick="loadUpdates(true)">Check now</button></div>
      <div class="muted" id="about" style="margin-top:14px;font-size:12px"></div>
    </div>
  </details>
</main>
<div id="toast"></div>
<script>
// ?token=... (from a shared link) is stored once and removed from the address bar.
var qp = new URLSearchParams(location.search).get('token');
if (qp) { try { localStorage.setItem('ss_token', qp); history.replaceState(null, '', location.pathname); } catch (e) {} }
function token() { try { return localStorage.getItem('ss_token') || ''; } catch (e) { return ''; } }
function $(id) { return document.getElementById(id); }
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
function when(t) { return t ? new Date(t).toLocaleString() : 'never'; }
function toast(t, kind) { var el = $('toast'); el.textContent = t; el.style.display = 'block'; el.style.borderLeftColor = kind === 'bad' ? 'var(--bad)' : kind === 'warn' ? 'var(--warn)' : 'var(--brand)'; clearTimeout(toast.t); toast.t = setTimeout(function () { el.style.display = 'none'; }, 3200); }
async function api(path, opts) {
  opts = opts || {};
  var headers = { 'content-type': 'application/json' };
  if (token()) headers['x-sitesentry-token'] = token();
  var res = await fetch(path, Object.assign({}, opts, { headers: headers }));
  if (res.status === 401) {
    var t = prompt('Dashboard token');
    if (t) { try { localStorage.setItem('ss_token', t); } catch (e) {} return api(path, opts); }
    throw new Error('token required');
  }
  var data = await res.json().catch(function () { return {}; });
  if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
  return data;
}
var editing = false;

async function load() {
  if (editing) return;
  try {
    var st = await api('/api/status');
    $('status').textContent = st.sites + ' tracked · ' + (st.watching ? 'watching' : 'not watching') + ' · Telegram ' + (st.telegram ? 'on' : 'off') + ' · v' + st.version;
    var sites = await api('/api/sites');
    SITES = sites;
    $('sites').innerHTML = sites.length ? sites.map(siteHtml).join('') : '<span class="muted">nothing tracked yet: scan a shop above</span>';
    loadRemoved();
  } catch (e) { $('sites').innerHTML = '<span class="bad">' + esc(e.message) + '</span>'; }
}

function diffHtml(d) {
  if (!d) return '';
  var parts = [];
  function list(arr, head, fmt) { if (arr && arr.length) parts.push('<div><b>' + head + ' (' + arr.length + ')</b> ' + arr.slice(0, 6).map(fmt).join(' · ') + (arr.length > 6 ? ' …' : '') + '</div>'); }
  list(d.added, '🆕 new', function (p) { return esc(p.name) + (p.price ? ' ' + esc(p.price) : ''); });
  list(d.backInStock, '✅ back', function (p) { return esc(p.name); });
  list(d.updated, '💸 price', function (p) { return esc(p.name) + ' ' + esc(p.oldPrice) + ' → ' + esc(p.newPrice); });
  list(d.sizesIn, '✅ sizes back', function (p) { return esc(p.name) + ' ' + esc((p.sizes || []).join(', ')); });
  list(d.lowStock, '🔻 low stock', function (p) { return esc(p.name) + (p.size ? ' ' + esc(p.size) : '') + ' — ' + p.left + ' left'; });
  list(d.sizesOut, '⛔ sizes sold out', function (p) { return esc(p.name) + ' ' + esc((p.sizes || []).join(', ')) + ((p.remaining || []).length ? ' (still ' + esc(p.remaining.join(', ')) + ')' : ''); });
  list(d.soldOut, '🔴 sold out', function (p) { return esc(p.name) + (p.unlisted ? ' (no longer listed)' : ''); });
  list(d.removed, '❌ gone', function (p) { return esc(p.name); });
  return parts.length ? '<div class="change">' + parts.join('') + '</div>' : '';
}

function siteHtml(s) {
  var prods = (s.products || []).map(function (p) {
    var sizes = (p.variants || []).map(function (v) { return '<span class="v' + (v.soldOut === true ? ' soldout' : '') + '" title="' + (v.soldOut === true ? 'sold out' : v.soldOut === false ? 'in stock' : 'stock not stated by the shop') + '"><b>' + esc(v.label) + '</b>' + esc(v.price || '') + (v.left != null && v.soldOut !== true ? ' · ' + v.left + ' left' : '') + '</span>'; }).join('');
    var tags = (p.facets || []).map(function (f) { return '<span class="v">' + esc(f) + '</span>'; }).join('');
    var name = p.url ? '<a href="' + esc(p.url) + '" target="_blank" rel="noopener">' + esc(p.name) + '</a>' : esc(p.name);
    // the same three states as the bot's /list: in stock, sold out, or not read yet
    var known = p.stock;   // already the shared verdict from the server
    var state = known === 'out' ? '<span class="v stock-out">🔴 sold out</span>' : known === 'in' ? '<span class="v" style="color:var(--green,#3fb950)">in stock</span>' : '<span class="v muted" title="the shop did not state stock; read on the next size check">❔ stock not read yet</span>';
    return '<div class="prod">' + name + ' ' + tags + state + (p.left != null && known !== 'out' ? '<span class="v">' + p.left + ' left</span>' : '') + '<br>'
      + (sizes || '<span class="v"><b>price</b>' + esc(p.price || '—') + '</span>' + (p.variantsError ? ' <span class="muted">sizes: ' + esc(p.variantsError) + '</span>' : '')) + '</div>';
  }).join('');
  var next = s.retryAt ? s.retryAt : (s.lastChecked || 0) + s.intervalMinutes * 60000;
  return '<div class="site">'
    + '<h3>' + (s.enabled ? '' : '⏸ ') + esc(s.name) + (s.shortcut ? ' <code>/' + esc(s.shortcut) + '</code>' : '') + (s.facet ? ' <span class="v"><b>shelf</b>' + esc(s.facet) + '</span>' : '') + (s.auth ? ' <span class="v" title="checked logged in">🔑 ' + esc(s.auth) + '</span>' : '') + '</h3>'
    + '<div class="muted"><a href="' + esc(s.url) + '" target="_blank" rel="noopener">' + esc(s.url) + '</a></div>'
    + '<div class="muted">' + s.count + ' items · ' + s.ladders + ' with sizes · ' + s.outOfStock + ' sold out · via ' + esc(s.via || '—') + ' · checked ' + when(s.lastChecked) + (s.enabled ? ' · next ' + when(next) : '') + '</div>'
    + (s.error ? '<div class="err">' + esc(s.error) + '</div>' : '<div class="ok">ok</div>')
    + (s.lastDiff ? '<div class="muted" style="margin-top:4px">last change ' + when(s.lastChange) + '</div>' + diffHtml(s.lastDiff) : '')
    + '<div style="margin-top:8px;display:flex;gap:6px;flex-wrap:wrap;align-items:center">'
    + '<button class="ghost" onclick="check(\\'' + esc(s.id) + '\\', false)">check</button>'
    + '<button class="ghost" onclick="check(\\'' + esc(s.id) + '\\', true)" title="re-read every product page for sizes and stock">sizes</button>'
    + '<button class="ghost" onclick="patch(\\'' + esc(s.id) + '\\', {enabled: ' + (!s.enabled) + '})">' + (s.enabled ? 'pause' : 'resume') + '</button>'
    + '<select onfocus="editing=true" onblur="editing=false" onchange="editing=false;patch(\\'' + esc(s.id) + '\\', {intervalMinutes: Number(this.value)})">'
    + [300, 360, 600, 720, 1440].map(function (m) { return '<option value="' + m + '"' + (m === s.intervalMinutes ? ' selected' : '') + '>every ' + (m / 60) + ' h</option>'; }).join('')
    + (([300, 360, 600, 720, 1440].indexOf(s.intervalMinutes) === -1) ? '<option selected value="' + s.intervalMinutes + '">every ' + s.intervalMinutes + ' min</option>' : '') + '</select>'
    + '<button class="ghost" onclick="del(\\'' + esc(s.id) + '\\')">remove</button></div>'
    + (prods ? '<details><summary>what it found (' + s.count + ')</summary>' + prods + '</details>' : '')
    + '</div>';
}

// ---------------- scan: the shop's own menu, named for tracking
var SHOP = null;
var SITES = [];
var LANG_NAME = { fr: 'Français', en: 'English', de: 'Deutsch', es: 'Español', it: 'Italiano', nl: 'Nederlands', pt: 'Português' };
function pageKey(u) {
  try { var x = new URL(String(u || '').trim()); var h = x.host.indexOf('www.') === 0 ? x.host.slice(4) : x.host; var p = x.pathname; while (p.length > 1 && p.charAt(p.length - 1) === '/') p = p.slice(0, -1); if (p === '/') p = ''; return h + p + x.search; }
  catch (e) { return String(u || ''); }
}
var TRACKED = {};
function wasRemoved(u) { var k = pageKey(u); for (var i = 0; i < REMOVED.length; i++) if (!REMOVED[i].facet && pageKey(REMOVED[i].url) === k) return REMOVED[i]; return null; }
async function scan(prefix) {
  var u = $('url').value.trim();
  if (!u) return toast('paste a shop URL first', 'bad');
  $('msg').textContent = 'reading the shop menu…'; $('tree').innerHTML = ''; SHOP = null;
  try {
    var a = $('tree-auth').value;
    var payload = { url: u, prefix: prefix || undefined };
    if (a === '-') payload.auth = ''; else if (a) payload.auth = a;
    var r = await api('/api/tree', { method: 'POST', body: JSON.stringify(payload) });
    if (r.kind === 'menu') { SHOP = r; return renderMenu(r); }
    SHOP = { auth: r.auth || null };
    $('msg').textContent = 'menu not readable · crawled ' + r.pages + ' pages';
    $('tree').innerHTML = r.tree ? crawlNode(r.tree) + trackBar() : '<span class="muted">nothing found — try a category URL and "Track this page"</span>';
  } catch (e) {
    if (/login page|logging in/i.test(e.message)) {
      $('msg').innerHTML = '🔒 ' + esc(e.message);
      $('tree').innerHTML = '<span class="muted">Pick the shop&#39;s login next to <b>Scan the shop</b>, or save it in <b>Settings → Site logins</b> (login page on this shop, e.g. https://gbox.example/mein-konto/) — then <b>automatic</b> finds it.</span>';
      $('settings-card').open = true; loadLogins();
    } else $('msg').textContent = e.message;
  }
}
function trackBar() { return '<div style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap;align-items:center"><button onclick="track()">Track ticked</button>'
  + '<label class="muted" style="display:flex;gap:6px;align-items:center"><input type="checkbox" id="separate" style="width:auto" onchange="markCovered()"> also watch ticked sub-categories separately</label></div>'; }
function menuNode(n) {
  var kids = (n.children || []).length ? '<div class="kids">' + n.children.map(menuNode).join('') + '</div>' : '';
  if (!n.url) return '<div class="tnode tgroup"><div class="muted" style="padding:4px 0">▸ ' + esc(n.title || n.label) + '</div>' + kids + '</div>';
  var tr = TRACKED[pageKey(n.url)];
  var multi = SHOP && (SHOP.langs || []).length > 1;
  var q = (n.name + ' ' + n.label + ' ' + (n.category || '') + ' ' + (n.qualifier || '') + ' ' + n.shortcut).toLowerCase();
  return '<div class="tnode" data-node="' + esc(n.id) + '" data-lang="' + esc(n.lang || (SHOP && SHOP.lang) || '') + '" data-q="' + esc(q) + '" data-tracked="' + (tr ? 1 : 0) + '"><label><input type="checkbox" class="pick" onchange="markCovered()" data-url="' + esc(n.url) + '" data-name="' + esc(n.name) + '" data-shortcut="' + esc(n.shortcut) + '" data-category="' + esc(n.category || '') + '" data-qualifier="' + esc(n.qualifier || '') + '"' + (tr ? ' disabled' : '') + '>'
    + '<span><b>' + esc(n.name) + '</b> <code>/' + esc(n.shortcut) + '</code>' + (n.count != null ? ' <span class="muted">· ' + n.count + ' items</span>' : '')
    + (multi ? ' <span class="ltag">' + esc(String(n.lang || SHOP.lang || '').toUpperCase()) + '</span>' : '')
    + (tr ? ' <span class="ttag">tracked as ' + esc(tr.name) + (tr.shortcut ? ' /' + esc(tr.shortcut) : '') + '</span>' : '')
    + (!tr && wasRemoved(n.url) ? ' <span class="ttag" title="ticking it brings back its items, stock and history">🕘 removed ' + esc(agoShort(wasRemoved(n.url).removedAt)) + ' — comes back with ' + wasRemoved(n.url).items + ' items</span>' : '')
    + '<span class="covered muted" style="display:none"> · covered by the category above</span><br><span class="muted">shop: “' + esc(n.label) + '” · <a href="' + esc(n.url) + '" target="_blank" rel="noopener">open</a></span></span></label>' + kids + '</div>';
}
function renderMenu(r) {
  TRACKED = {};
  (SITES || []).forEach(function (x) { TRACKED[pageKey(x.url)] = x; });
  var langs = (r.langs || []).filter(Boolean);
  var tools = '<div class="ttools"><input id="tq" placeholder="search categories… (flower, hash, cbd)" oninput="filterTree()">'
    + '<button class="ghost" onclick="tickShown(true)">tick shown</button><button class="ghost" onclick="tickShown(false)">untick all</button>'
    + '<button class="ghost" id="tfold" onclick="foldTree()">collapse</button>'
    + '<label class="muted" style="display:inline-flex;gap:6px;align-items:center"><input type="checkbox" id="thide" style="width:auto" onchange="filterTree()"> hide tracked</label></div>'
    + (langs.length > 1 ? '<div class="tlangs"><span class="muted">this shop has ' + langs.length + ' languages:</span> ' + langs.map(function (l) { return '<label class="lchip"><input type="checkbox" value="' + esc(l) + '"' + (l === r.lang ? ' checked' : '') + ' onchange="filterTree()" style="width:auto"> ' + esc(LANG_NAME[l] || l) + '</label>'; }).join('') + '</div>' : '')
    + '<div class="muted" id="tcount" style="font-size:12px;margin:6px 0"></div>';
  var visible = r.nodes.filter(function (n) { return !n.hidden; });
  var hidden = r.nodes.filter(function (n) { return n.hidden; });
  $('msg').innerHTML = '<b>' + esc(r.siteName) + '</b> · ' + esc(r.lang) + ' · from ' + esc(r.via)
    + ' · prefix <input id="prefix" value="' + esc(r.prefix) + '" maxlength="5" style="width:72px;display:inline-block;text-transform:uppercase"> <button class="ghost" onclick="scan($(\\'prefix\\').value.trim().toUpperCase())">rename</button>';
  $('tree').innerHTML = tools + visible.map(menuNode).join('')
    + (hidden.length ? '<details><summary>not in the shop menu</summary>' + hidden.map(menuNode).join('') + '</details>' : '') + trackBar();
  filterTree();
}
// search, language and "hide tracked" decide which rows show; a group shows when any child does
function filterTree() {
  var q = (($('tq') || {}).value || '').toLowerCase().trim();
  var langUi = document.querySelector('#tree .tlangs');
  var langs = Array.prototype.map.call(document.querySelectorAll('#tree .tlangs input:checked'), function (x) { return x.value; });
  var hide = $('thide') && $('thide').checked;
  var nodes = Array.prototype.slice.call(document.querySelectorAll('#tree .tnode')).reverse();
  var shown = 0, total = 0;
  nodes.forEach(function (el) {
    var group = el.classList.contains('tgroup');
    var ok = !group && (!q || el.dataset.q.indexOf(q) >= 0) && (!langUi || !el.dataset.lang || langs.indexOf(el.dataset.lang) >= 0) && !(hide && el.dataset.tracked === '1');
    if (!ok && el.querySelector(':scope > .kids > .tnode:not(.off)')) ok = true;
    el.classList.toggle('off', !ok);
    if (!group) { total++; if (ok) shown++; }
  });
  if ($('tcount')) $('tcount').textContent = shown === total ? total + ' categories' : shown + ' of ' + total + ' categories shown';
}
function tickShown(on) {
  document.querySelectorAll('#tree input.pick').forEach(function (b) { if (!b.disabled) b.checked = on && !b.closest('.off'); });
  markCovered();
}
function foldTree() { var t = $('tree'); t.classList.toggle('folded'); $('tfold').textContent = t.classList.contains('folded') ? 'expand' : 'collapse'; }
function crawlNode(n) {
  var kids = (n.children || []).length ? '<div class="kids">' + n.children.map(crawlNode).join('') + '</div>' : '';
  return '<div data-node="c"><label><input type="checkbox" class="pick" onchange="markCovered()" data-url="' + esc(n.url) + '" data-name="' + esc(n.name) + '"' + (n.items ? '' : ' disabled') + '><span><b>' + esc(n.name) + '</b> <span class="muted">' + (n.items ? '· ' + n.items + ' items' : '· no items here') + '</span><span class="covered muted" style="display:none"> · covered by the section above</span></span></label>' + kids + '</div>';
}
function coveredBy(box) {
  var el = box.closest('[data-node]');
  while (el && el.parentElement && (el = el.parentElement.closest('[data-node]'))) {
    var up = el.querySelector(':scope > label > input.pick');
    if (up && up.checked) return up;
  }
  return null;
}
function markCovered() {
  var sep = $('separate') && $('separate').checked;
  document.querySelectorAll('#tree input.pick').forEach(function (b) {
    var tag = b.closest('label').querySelector('.covered');
    if (tag) tag.style.display = b.checked && !sep && coveredBy(b) ? '' : 'none';
  });
}
async function track() {
  var sep = $('separate') && $('separate').checked;
  var picked = Array.prototype.slice.call(document.querySelectorAll('#tree input.pick:checked')).filter(function (b) { return sep || !coveredBy(b); });
  if (!picked.length) return toast('nothing ticked', 'bad');
  var ok = 0, skipped = 0, back = 0;
  for (var i = 0; i < picked.length; i++) {
    var b = picked[i];
    // each ticked category is added with ITS OWN url (1.5 posted the pasted URL for every one)
    try { await api('/api/sites', { method: 'POST', body: JSON.stringify({ url: b.dataset.url, name: b.dataset.name, shortcut: b.dataset.shortcut || null, category: b.dataset.category || null, qualifier: b.dataset.qualifier || null, auth: (SHOP && SHOP.auth) || null }) }).then(function (r) { if (r && r.restored) back++; }); ok++; }
    catch (e) { if (e.message.indexOf('already tracked') >= 0) skipped++; else toast(b.dataset.name + ': ' + e.message, 'bad'); }
  }
  toast(ok + ' tracked' + (back ? ' (' + back + ' came back with their history)' : '') + (skipped ? ' · ' + skipped + ' already tracked' : '')); $('tree').innerHTML = ''; $('msg').textContent = ''; load();
}
var REMOVED = [];
function agoShort(ms) { var m = Math.round((Date.now() - (ms || 0)) / 60000); return m < 90 ? m + ' min ago' : m < 2880 ? Math.round(m / 60) + ' h ago' : Math.round(m / 1440) + ' d ago'; }
async function loadRemoved() {
  try {
    var r = await api('/api/sites/removed');
    REMOVED = r.removed || [];
    $('removed-card').style.display = REMOVED.length ? '' : 'none';
    $('removed-count').textContent = REMOVED.length ? '(' + REMOVED.length + ')' : '';
    $('removed-list').innerHTML = REMOVED.map(function (x, i) {
      return '<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;padding:6px 0;border-top:1px solid #8883">'
        + '<span style="flex:1 1 240px"><b>' + esc(x.name) + '</b>' + (x.shortcut ? ' <code>/' + esc(x.shortcut) + '</code>' : '') + (x.auth ? ' 🔑 ' + esc(x.auth) : '')
        + '<span class="muted"> · ' + x.items + ' items · removed ' + esc(agoShort(x.removedAt)) + '</span><br>'
        + '<a class="muted" style="font-size:12px" href="' + esc(x.url) + '" target="_blank" rel="noopener">' + esc(x.url) + '</a></span>'
        + '<button class="ghost" onclick="restoreRemoved(' + i + ')">restore</button>'
        + '<button class="ghost" onclick="forgetRemoved(' + i + ')" title="delete its remembered items for good">forget</button></div>';
    }).join('');
  } catch (e) { /* nothing remembered */ }
}
async function restoreRemoved(i) {
  var x = REMOVED[i]; if (!x) return;
  try { var r = await api('/api/sites/removed', { method: 'POST', body: JSON.stringify({ url: x.url, facet: x.facet || null }) }); toast(r.site.name + ' is back with ' + r.site.count + ' items'); load(); }
  catch (e) { toast(e.message, 'bad'); }
}
async function forgetRemoved(i) {
  var x = REMOVED[i]; if (!x) return;
  if (!confirm('Forget ' + x.name + ' for good? Its remembered items and stock are deleted.')) return;
  try { await api('/api/sites/removed', { method: 'DELETE', body: JSON.stringify({ url: x.url, facet: x.facet || null }) }); loadRemoved(); }
  catch (e) { toast(e.message, 'bad'); }
}
async function addPlain() {
  var u = $('url').value.trim();
  if (!u) return toast('URL required', 'bad');
  try { var r = await api('/api/sites', { method: 'POST', body: JSON.stringify({ url: u, name: u.replace(/^https?:\\/\\//, '') }) }); toast(r.restored ? 'back with ' + r.site.count + ' remembered items' : 'tracked'); load(); }
  catch (e) { toast(e.message, 'bad'); }
}
async function check(id, refresh) {
  toast(refresh ? 're-reading sizes… (8 s between product pages)' : 'checking…');
  try {
    var r = await api('/api/sites/' + encodeURIComponent(id) + '/check', { method: 'POST', body: JSON.stringify({ refresh: !!refresh }) });
    toast(r.error ? r.error : r.changed ? (r.alerted === true ? 'change found — alert sent' : r.alerted === false ? 'change found — alert queued' : 'change found (Telegram not set up)') : r.held ? 'fewer products than usual: re-checking in 15 min' : r.first ? 'baseline recorded' : 'no change', r.error ? 'bad' : 'ok');
  } catch (e) { toast(e.message, 'bad'); }
  load();
}
async function patch(id, change) { try { await api('/api/sites/' + encodeURIComponent(id), { method: 'PATCH', body: JSON.stringify(change) }); load(); } catch (e) { toast(e.message, 'bad'); } }
async function del(id) { if (!confirm('stop watching ' + id + '? It is kept 30 days under Recently removed: add the page again and it comes back with its items.')) return; try { await api('/api/sites/' + encodeURIComponent(id), { method: 'DELETE', body: '{}' }); load(); } catch (e) { toast(e.message, 'bad'); } }
load();
setInterval(function () { if (!document.hidden) load(); }, 30000);   // the watcher keeps working; keep the page current
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(function () {});

// ---------------- settings (optional Telegram) and updates
async function loadSettings() {
  try {
    var s = await api('/api/settings');
    var t = s.telegram;
    $('tg-status').innerHTML = t.on ? '<span style="color:var(--green,#3fb950)">● on</span> · token ' + esc(t.token) + ' → chat ' + esc(t.chat) + (t.tokenFromEnv || t.chatFromEnv ? ' (from the environment)' : '')
      : 'off — set a token and a chat to get alerts in Telegram.';
    $('tg-token').placeholder = t.tokenFromEnv ? 'set by SITESENTRY_BOT_TOKEN' : (t.token || '123456789:AA…');
    $('tg-token').disabled = t.tokenFromEnv;
    if (document.activeElement !== $('tg-chat')) $('tg-chat').value = t.chat || '';
    $('tg-chat').disabled = t.chatFromEnv;
    $('about').innerHTML = 'SiteSentry ' + esc(s.version) + ' · data folder <code>' + esc(s.data) + '</code>';
  } catch (e) { $('tg-status').textContent = e.message; }
}
async function saveTg() {
  var b = { chatId: $('tg-chat').value };
  if ($('tg-token').value.trim() || confirm('Save with an empty token? That switches Telegram alerts off.')) b.botToken = $('tg-token').value;
  try { var r = await api('/api/settings', { method: 'POST', body: JSON.stringify(b) }); $('tg-token').value = ''; toast(r.on ? 'Telegram alerts on' : 'saved — alerts are off until token and chat are both set'); loadSettings(); load(); }
  catch (e) { toast(e.message, 'bad'); }
}
async function testTg() {
  try { await api('/api/settings/test', { method: 'POST', body: '{}' }); toast('test sent — check Telegram'); } catch (e) { toast(e.message, 'bad'); }
}
async function loadUpdates(force) {
  try {
    var u = await api('/api/updates' + (force ? '?force=1' : ''));
    if (u.error) { $('upd').textContent = 'You have ' + u.current + '. ' + u.error + '.'; return; }
    $('upd').innerHTML = u.available
      ? '<b>' + esc(u.latest) + '</b> is out (you have ' + esc(u.current) + ') · <a href="' + esc(u.url) + '" target="_blank" rel="noopener">release page</a> '
        + u.assets.map(function (a) { return '<a href="' + esc(a.url) + '">' + esc(a.name) + '</a>'; }).join(' · ')
      : 'up to date — ' + esc(u.current) + ' is the latest release.';
    if (u.available) $('status').textContent += ' · update ' + u.latest + ' available';
  } catch (e) { $('upd').textContent = e.message; }
}
loadUpdates(false);

// ---------------- site logins
async function loadLogins() {
  try {
    var r = await api('/api/logins');
    $('logins').innerHTML = r.logins.length ? r.logins.map(function (l) { return '🔑 <b>' + esc(l.name) + '</b> · ' + esc(l.username) + ' · ' + esc(l.loginUrl) + ' <button class="ghost" style="padding:2px 8px" onclick="dropLogin(\\'' + esc(l.name) + '\\')">×</button>'; }).join('<br>') : 'none saved';
    var sel = $('tree-auth'); var keep = sel.value;
    sel.innerHTML = '<option value="">login: automatic</option><option value="-">no login</option>' + r.logins.map(function (l) { return '<option value="' + esc(l.name) + '">🔑 ' + esc(l.name) + '</option>'; }).join('');
    sel.value = keep;
  } catch (e) { $('logins').textContent = e.message; }
}
async function saveLogin() {
  try {
    await api('/api/logins', { method: 'POST', body: JSON.stringify({ name: $('lg-name').value, username: $('lg-user').value, password: $('lg-pass').value, loginUrl: $('lg-url').value }) });
    $('lg-pass').value = ''; toast('login saved'); loadLogins();
  } catch (e) { toast(e.message, 'bad'); }
}
async function dropLogin(name) {
  if (!confirm('Delete the login "' + name + '"? Sites using it will be checked without it.')) return;
  try { await api('/api/logins', { method: 'DELETE', body: JSON.stringify({ name: name }) }); loadLogins(); } catch (e) { toast(e.message, 'bad'); }
}
loadLogins();
</script>
</body></html>`;

server.listen(PORT, HOST, () => {
  const shown = HOST === '0.0.0.0' ? '127.0.0.1' : HOST;
  const link = `http://${shown}:${PORT}/${TOKEN ? `?token=${encodeURIComponent(TOKEN)}` : ''}`;
  console.log(`SiteSentry ${VERSION} dashboard: http://${shown}:${PORT}/${TOKEN ? ' (token required; the link below logs this browser in)' : ''}`);
  if (TOKEN) console.log(`  ${link}`);
  if (!TOKEN && !/^(127\.|localhost$|::1$)/.test(HOST)) console.log('⚠️  reachable from the network without SITESENTRY_TOKEN: anyone on this network can use it');
  if (WATCH) { startWatching(); console.log(`watching every 30 s${notifyConfigured() ? ', alerts to Telegram' : ' (Telegram not configured: changes are shown here only)'}`); }
  if (process.argv.includes('--open')) {
    const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open';
    import('node:child_process').then(({ spawn }) => {
      try { spawn(opener, process.platform === 'win32' ? ['""', link] : [link], { detached: true, stdio: 'ignore', shell: process.platform === 'win32' }).unref(); } catch { /* no browser */ }
    });
  }
});
