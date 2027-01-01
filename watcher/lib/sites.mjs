// Sites engine inside the bot — SiteSentry's extraction/diff, driven by the bot itself.
// Storage is one JSON file so the dashboard, the scheduler and a restart all agree.
// Shared engine file: identical in miss-delta (bot/lib) and SiteSentry (watcher/lib).
import { readFileSync, writeFileSync, mkdirSync, renameSync, existsSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractProducts, extractVariants, detectStock, stripTags, deriveFacets, sameFacet } from './vendor/extract.mjs';
import { diffProducts, isEmptyChange, productIdentity } from './vendor/diff.mjs';
import { describeProduct, escapeHtml } from './catalog/index.mjs';

const TIMEOUT_MS = Number(process.env.SITE_TIMEOUT_MS || process.env.SITESENTRY_TIMEOUT_MS || 20000);
// Runtime files (backoff.json) live here. SITES_DATA_DIR lets the desktop app keep them in the
// user's profile instead of inside a read-only app bundle.
export const DATA_DIR = process.env.SITES_DATA_DIR || fileURLToPath(new URL('../data/', import.meta.url));
// A normal browser UA: a bot-ish string gets 403/429 from Shopify and Cloudflare.
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

/**
 * Read sites.json. A missing file is an empty list; an unreadable one is NOT.
 * Before 1.35 a parse error returned { sites: [] } and the next save overwrote the real file,
 * losing every tracked shop and its history. Now: fall back to the last good copy (.bak, kept by
 * saveSites), and if that is unusable too, throw so nothing gets saved over it.
 */
export function loadSites(file) {
  let raw;
  try { raw = readFileSync(file, 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') return { sites: [] };
    throw e;
  }
  const parse = (text) => { const d = JSON.parse(text); if (!d || !Array.isArray(d.sites)) throw new Error('no "sites" array'); return d; };
  try { return parse(raw); } catch (err) {
    // Keep the damaged file instead of silently continuing on an older backup: falling back to
    // sites.json.bak lost every site added since that backup (dune-lab, 2026-12-13) with no trace.
    try { writeFileSync(`${file}.corrupt-${Date.now()}.bak`, raw); } catch { /* best effort */ }
    try {
      const back = parse(readFileSync(`${file}.bak`, 'utf8'));
      console.error(`sites: ${file} is unreadable (${err.message}); using ${file}.bak after keeping the damaged file`);
      if (typeof globalThis.__sitesNotice === 'function') globalThis.__sitesNotice(`sites.json was damaged (${err.message}); continued from the backup. The damaged file was kept.`);
      return back;
    } catch { /* no usable backup */ }
    const e = new Error(`${file} is unreadable (${err.message}) and there is no usable ${file}.bak. Fix or remove it by hand; nothing was overwritten.`);
    e.code = 'SITES_CORRUPT';
    throw e;
  }
}

export function saveSites(file, data) {
  mkdirSync(dirname(file), { recursive: true });
  // Atomic: a scrape finishing mid-write (or a power cut) must not leave a truncated
  // sites.json — that file is the only record of what each shop looked like last time.
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
    // keep the previous good file as .bak: loadSites falls back to it if this one is ever damaged
    if (existsSync(file)) { try { renameSync(file, `${file}.bak`); } catch { /* best effort */ } }
    renameSync(tmp, file);
  } catch (err) {
    try { if (existsSync(tmp)) unlinkSync(tmp); } catch {}
    throw err;
  }
}

function slug(url, name) {
  return (name || url).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
}

const RESERVED = new Set(['http', 'https', 'www', 'site', 'web', 'url', 'com', 'net', 'org', 'shop']);

// The shortcut becomes a real command (/shop-a). Taking the first characters of a URL gave
// "/http" for a site whose name was its URL; take the host label and refuse scheme words.
export function makeShortcut(name, url, taken = []) {
  const fromUrl = (() => {
    try {
      const host = new URL(url).host.replace(/^www\./, '');
      return host.split('.')[0];
    } catch { return ''; }
  })();
  const clean = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const candidates = [clean(name), clean(fromUrl)].filter(Boolean);
  let base = candidates.find((c) => !RESERVED.has(c)) || clean(fromUrl) || 'site';
  base = base.slice(0, 10);
  if (base.length < 2) base = `site${base}`;
  let sc = base;
  let n = 2;
  const used = new Set(taken.map((t) => String(t).toLowerCase()));
  while (used.has(sc)) { sc = `${base.slice(0, 8)}${n}`; n += 1; }
  return sc;
}

// ---------------------------------------------------------------- removed sites are remembered
// A removed site is kept in data.removed for 30 days (at most 60), with its products, sizes, stock
// and sold-out memory. Adding the same page again brings it back as if it had never left: same id
// (so /newitems history lines up), same baseline, so the first check reports what changed while
// it was gone instead of starting a quiet new baseline. { fresh: true } starts over instead.
const REMOVED_DAYS = 30;
const REMOVED_MAX = 60;
/** One page, however it was written: limegrove.example/x = www.limegrove.example/x/ */
export function pageKey(url) {
  try { const u = new URL(String(url || '').trim()); return `${u.host.replace(/^www\./, '')}${u.pathname.replace(/\/+$/, '')}${u.search}`; }
  catch { return String(url || ''); }
}
export function removedSites(data, now = Date.now()) {
  const keep = (data.removed || []).filter((r) => r && now - (r.removedAt || 0) < REMOVED_DAYS * 86400e3);
  if (keep.length !== (data.removed || []).length) data.removed = keep;
  return keep;
}
function takeRemoved(data, url, facet) {
  const list = removedSites(data);
  const i = list.findIndex((r) => pageKey(r.url) === pageKey(url) && (r.facet || null) === (facet || null));
  if (i === -1) return null;
  const [r] = list.splice(i, 1);
  data.removed = list;
  return r;
}

export function addSite(data, { url, name, intervalMinutes = 60, chatId, deep = true, auth = null, facet = null, shortcut = null, category = null, qualifier = null, fresh = false }) {
  if (!/^https?:\/\//i.test(url || '')) throw new Error('url must start with http(s)://');
  const old = fresh ? null : takeRemoved(data, url, facet);
  if (old) {
    const taken = data.sites.map((x) => x.shortcut).filter(Boolean);
    const { removedAt, ...back } = old;
    const restored = {
      ...back,
      id: data.sites.some((x) => x.id === old.id) ? `${old.id}-${data.sites.length + 1}` : old.id,
      url,
      // as if it was never removed: its own name and command win over what the scan suggests
      name: old.name || name,
      shortcut: pickShortcut(old.shortcut || shortcut, old.name || name, url, taken),
      auth: auth || old.auth || null,
      intervalMinutes: Math.max(MIN_INTERVAL_MINUTES, Number(intervalMinutes) || old.intervalMinutes || MIN_INTERVAL_MINUTES),
      chatId: chatId || old.chatId || null,
      enabled: true,
      restoredAt: Date.now(),
      removedFor: Date.now() - removedAt,
      ...(category ? { category: String(category) } : {}),
      ...(qualifier ? { qualifier: String(qualifier) } : {}),
    };
    data.sites.push(restored);
    return data;
  }
  // A facet-pinned site shares the page with its parent, so the id must include the facet.
  const id = slug(url, facet ? `${name || ''}-${facet}` : name) || `site-${data.sites.length + 1}`;
  if (data.sites.some((s) => s.id === id)) throw new Error(`already tracked: ${id}`);
  data.sites.push({
    id, url, name: name || url,
    shortcut: pickShortcut(shortcut, name || url, url, data.sites.map((x) => x.shortcut).filter(Boolean)),
    deep: deep !== false, auth: auth || null, intervalMinutes: Math.max(MIN_INTERVAL_MINUTES, Number(intervalMinutes) || MIN_INTERVAL_MINUTES),
    enabled: true, chatId: chatId || null, lastChecked: 0, count: 0, error: null, products: [],
    facet: facet || null,
    ...(category ? { category: String(category) } : {}),
    ...(qualifier ? { qualifier: String(qualifier) } : {}),
  });
  return data;
}

// A shortcut chosen by the category scan (/shopa) is kept when it is free; otherwise a number is
// appended, exactly like a generated one.
function pickShortcut(wanted, name, url, taken) {
  const w = String(wanted || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 10);
  if (!w || w.length < 2 || RESERVED.has(w)) return makeShortcut(name, url, taken);
  return makeShortcut(w, url, taken);
}

/**
 * Write the result of a check back without losing edits made while it ran.
 * A check can take minutes (8 s between product pages). Saving the copy it started from used to
 * undo anything the dashboard did meanwhile: a renamed site, a new site, a deleted one came back.
 * Settings come from the file as it is now; only what the check measured comes from `checked`.
 */
const USER_FIELDS = ['name', 'url', 'shortcut', 'intervalMinutes', 'enabled', 'auth', 'adapter', 'chatId', 'facet', 'category', 'qualifier'];
export function storeCheckedSite(file, checked) {
  const data = loadSites(file);
  const i = data.sites.findIndex((x) => x.id === checked.id);
  if (i === -1) return null;                       // deleted while we were checking: do not bring it back
  const now = data.sites[i];
  const merged = { ...checked };
  for (const k of USER_FIELDS) { if (k in now) merged[k] = now[k]; else delete merged[k]; }
  // "deep" is a setting the user may change, but the engine turns it off after repeated 429s;
  // keep the engine's "off", otherwise keep the user's value
  merged.deep = checked.deep === false ? false : now.deep;
  data.sites[i] = merged;
  saveSites(file, data);
  return merged;
}

export function removeSite(data, id) {
  const site = data.sites.find((s) => s.id === id);
  if (!site) return false;
  data.sites = data.sites.filter((s) => s.id !== id);
  const rest = removedSites(data).filter((r) => !(pageKey(r.url) === pageKey(site.url) && (r.facet || null) === (site.facet || null)));
  data.removed = [{ ...site, removedAt: Date.now() }, ...rest].slice(0, REMOVED_MAX);
  return true;
}

// Five hours between checks: anything faster is noise (and gets shops to throttle us).
export const MIN_INTERVAL_MINUTES = 300;

export function dueSites(data, now = Date.now()) {
  // A shop that told us "retry after 16:18" must not be touched until 16:18. Asking during the
  // cooldown (even just to be refused) restarts the shop's timer, which is what kept the loop alive.
  // After a block, only ONE watch per shop goes per sweep until the shop answers normally again:
  // Shop A tests the water, Shop B waits for the next sweep instead of following straight away.
  const probing = new Set();
  return data.sites.filter((s) => {
    const due = isDue(s, now);
    if (!due) return false;
    let host = '';
    try { host = new URL(s.url).host; } catch { /* unusable url */ }
    if (host && recentlyBlocked(host, now)) {
      if (probing.has(host)) return false;
      probing.add(host);
    }
    return true;
  });
}
function isDue(s, now) {
  if (s.enabled === false) return false;
  let host = '';
  try { host = new URL(s.url).host; } catch { /* unusable url */ }
  const until = host ? coolingDown(host, now) : null;
  if (until && now < until) {
    // Keep the visible "next HH:MM" honest without touching the network.
    s.retryAt = Math.max(s.retryAt || 0, until);
    return false;
  }
  // retryAt is "not before": a backoff, a daily test for a blocking shop, or the startup spread. Before
  // 1.39 a future retryAt could only make a check come EARLIER, so any wait longer than the interval was
  // ignored and the startup spread never spread anything.
  if (s.retryAt) return now >= s.retryAt;
  return (s.lastChecked || 0) + Math.max(1, s.intervalMinutes) * 60000 <= now;
}


// JSON from a shop API. Honours the host cooldown and sets one on 429/503, like page fetches do.
// (shopifyJson used plain fetch() before: no cooldown check, no backoff, no DNS-over-HTTPS.)
async function getJson(url) {
  let host = '';
  try { host = new URL(url).host; } catch { return null; }
  if (coolingDown(host)) return null;
  await hostTurn(host);
  if (coolingDown(host)) return null;                // another watch was blocked while we waited
  let res;
  try {
    res = await netFetch(url, { redirect: 'follow', signal: AbortSignal.timeout(TIMEOUT_MS), headers: { 'user-agent': UA, accept: 'application/json' } });
  } catch { return null; }
  const header = (k) => (res.headers && typeof res.headers.get === 'function' ? res.headers.get(k) : res.headers && res.headers[k]);
  if (res.status === 429 || res.status === 503) {
    const retry = Number(header('retry-after'));
    coolDown(host, Number.isFinite(retry) && retry > 0 ? retry / 60 : 0);
    return null;
  }
  if (!res.ok) return null;
  hostOk(host);
  try { return { body: JSON.parse(await res.text()), header }; } catch { return null; }
}

// Shopify exposes the same collection as JSON — more reliable than scraping the HTML page.
function shopifyJsonUrl(url) {
  try {
    const u = new URL(url);
    const m = u.pathname.match(/^\/collections\/([^/]+)/);
    if (!m) return null;
    return `${u.origin}/collections/${m[1]}/products.json?limit=250`;
  } catch { return null; }
}

async function shopifyJson(url) {
  const j = shopifyJsonUrl(url);
  if (!j) return null;
  // 250 per page; collections above that used to be cut silently and the rest reported "gone"
  const products = [];
  for (let page = 1; page <= 8; page += 1) {
    const got = await getJson(`${j}&page=${page}`);
    if (!got || !got.body || !Array.isArray(got.body.products)) { if (page === 1) return null; break; }
    products.push(...got.body.products);
    if (got.body.products.length < 250) break;
  }
  const body = { products };
  return body.products.map((p) => {
    const vs = p.variants || [];
    // Shopify's collection JSON carries availability per variant, so the ladder AND the stock
    // state arrive without opening a single product page — which is what the shop throttles.
    const money = (raw) => {
      const n = Number(raw);
      if (!Number.isFinite(n) || n <= 0) return null;   // "0,00 €" is a placeholder, not a price
      return `${n.toFixed(2).replace('.', ',')} €`;
    };
    const variants = vs.map((v) => ({
      label: v.title,
      price: money(v.price),
      ...(v.available === false ? { soldOut: true } : v.available === true ? { soldOut: false } : {}),
    }));
    const inStock = variants.find((v) => !v.soldOut && v.price) || variants.find((v) => v.price) || variants[0] || null;
    return {
      name: p.title,
      price: inStock ? inStock.price : (variants[0] ? variants[0].price : null),
      weight: inStock ? inStock.label : (vs[0] ? vs[0].title : null),
      url: `https://${new URL(url).host}/products/${p.handle}`,
      variants,
      variantsAt: Date.now(),          // complete from JSON: do not spend a product fetch on it
      stock: stockOf({ variants }),
    };
  });
}

import { netFetch } from './net.mjs';
import stockLib from './stock.cjs';
const { stockOf, withStatedStock } = stockLib;
export { stockOf };

async function fetchPage(url, authName) {
  if (authName) {
    const { fetchAuthed } = await import('./auth.mjs');
    const { html } = await fetchAuthed(url, authName);
    return html;
  }
  let host = '';
  try { host = new URL(url).host; } catch {}
  const wait = retryUntil.get(host);
  if (wait && wait > Date.now()) {
    const tz = process.env.BOT_TZ || 'Europe/Vienna';
    const at = new Date(wait).toLocaleTimeString('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit' });
    throw new Error(`cooling down until ${at} (${tz}) after the shop rate-limited us`);
  }
  await hostTurn(host);

  const res = await netFetch(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: {
      'user-agent': UA,
      accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'accept-language': 'en-US,en;q=0.9',
    },
  });
  if (res.status === 429 || res.status === 503) {
    // Shopify/Cloudflare rate limits: back off instead of hammering the same host.
    const retry = Number(res.headers.get('retry-after'));
    const mins = Number.isFinite(retry) && retry > 0 ? retry / 60 : 0;
    // The message shows when WE will ask again (the shop's Retry-After or our longer escalation),
    // not just the shop's header: the log said "retry after 15:40" while the dashboard said 07:53.
    const waited = coolDown(host, mins);                     // escalates on repetition
    // Time is shown in the viewer's zone, never UTC: "until 13:34 UTC" when the clock says 14:43
    // is exactly the confusion this avoids. The store carries the zone; fall back to the host's.
    const untilAt = new Date(Date.now() + waited * 60000);
    const tz = process.env.BOT_TZ || 'Europe/Vienna';
    const until = untilAt.toLocaleTimeString('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit' });
    throw new Error(`HTTP ${res.status} — rate limited, retry after ${until} (${tz})`);
  }
  if (res.status === 403 || res.status === 401) {
    // Cloudflare challenge: our UA is not enough, the page wants a real browser.
    coolDown(host, 360);
    throw new Error(`HTTP ${res.status} — the shop blocks automated requests (retry in 6 h)`);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  hostOk(host);
  return res.text();
}

/**
 * Check one site and mutate it with the new state.
 * @returns {{changed:boolean, first:boolean, diff:object, via:string, count:number}}
 */
const VARIANTS_TTL = Number(process.env.VARIANTS_TTL_MS || 6 * 3600 * 1000);

// Host cooldowns survive a restart: a shop that told us 429 does not want to hear from us in 10 s.
// fileURLToPath, not URL.pathname: .pathname gives '/C:/Users/Gee%20N/...' on Windows, which is no path at all
const BACKOFF_FILE = join(DATA_DIR, 'backoff.json');
const RECENT_MS = 24 * 3600e3;
function loadBackoff() {
  try {
    const raw = JSON.parse(readFileSync(BACKOFF_FILE, 'utf8'));
    const now = Date.now();
    // Expired entries are kept for a day: they mark a shop that blocked us recently, so the first
    // requests after the block are paced (see dueSites). Older versions simply ignore them.
    return new Map(Object.entries(raw).filter(([, until]) => Number(until) > now - RECENT_MS).map(([h, u]) => [h, Number(u)]));
  } catch { return new Map(); }
}
const retryUntil = loadBackoff();
function saveBackoff() {
  try {
    const out = {};
    for (const [host, until] of retryUntil) if (until > Date.now() - RECENT_MS) out[host] = until;
    mkdirSync(dirname(BACKOFF_FILE), { recursive: true });
    writeFileSync(BACKOFF_FILE, JSON.stringify(out, null, 2));
  } catch { /* best effort */ }
}
const hostStrikes = new Map();          // host -> consecutive rate limits

export function coolDown(host, minutes) {
  // A shop that keeps saying 429 gets a longer silence each time: 2, 5, 15, 30, 60 minutes, then
  // it stays quiet for the day. Retrying every 60 s (1.33.95) hammered shop-b for hours.
  const strikes = (hostStrikes.get(host) || 0) + 1;
  hostStrikes.set(host, strikes);
  const ladder = [2, 5, 15, 30, 60, 240];
  const wait = Math.max(Number(minutes) || 0, ladder[Math.min(strikes - 1, ladder.length - 1)]);
  retryUntil.set(host, Date.now() + wait * 60000);
  saveBackoff();
  return wait;
}

export function resetCooldown(host) {
  if (hostStrikes.delete(host)) saveBackoff();
  if (retryUntil.delete(host)) saveBackoff();
}
export function coolingDown(host, now = Date.now()) {
  const until = retryUntil.get(host);
  return until && until > now ? until : null;
}
/** A shop that blocked us in the last 24 h and has not answered normally since. */
export function recentlyBlocked(host, now = Date.now()) {
  const until = retryUntil.get(host);
  return !!until && until > now - RECENT_MS;
}

// ---------------------------------------------------------------- one request at a time per shop
// Shop A and Shop B fell due in the same minute and were fetched seconds apart, and the size
// reader added a product page every 8 s on top: from Shopify's side, one address asking for a lot.
// Every request to a host now takes a turn at least SITES_HOST_GAP_MS apart (default 10 s), across
// all watches, the size reader and manual checks. Reserved test hosts (*.test, localhost) are exempt.
const HOST_GAP_MS = Math.max(0, Number(process.env.SITES_HOST_GAP_MS ?? 10000));
const nextSlot = new Map();
async function hostTurn(host) {
  if (!HOST_GAP_MS || !host || /(^|\.)(test|localhost)$|^127\./.test(host)) return;
  const now = Date.now();
  const slot = Math.max(now, nextSlot.get(host) || 0);
  nextSlot.set(host, slot + HOST_GAP_MS);
  if (slot > now) await new Promise((r) => setTimeout(r, slot - now));
}
/** The shop answered normally: forget its strikes and its "recently blocked" mark. */
function hostOk(host) {
  hostStrikes.delete(host);
  const until = retryUntil.get(host);
  if (until && until <= Date.now()) { retryUntil.delete(host); saveBackoff(); }
}

// "Only 2 left", "Plus que 1 en stock", "Nur noch 3 auf Lager", "Quedan 2": the small print some
// themes show on the product page. Numbers above 20 are ignored (that is a stock level, not a warning).
export function detectLeft(html) {
  const text = stripTags(String(html || '')).replace(/\s+/g, ' ');
  const res = [
    /\b(?:only|just)\s+(\d{1,3})\s+(?:left|remaining|in stock)\b/i,
    /\b(\d{1,3})\s+(?:left in stock|items? left|pieces? left)\b/i,
    /\b(?:plus que|seulement|il reste|reste)\s+(\d{1,3})\s+(?:en stock|articles?|pi[eè]ces?|exemplaires?|disponibles?)?/i,
    /\b(?:nur noch|noch)\s+(\d{1,3})\s+(?:st[uü]ck|auf lager|verf[uü]gbar|vorr[aä]tig|artikel)\b/i,
    /\b(?:solo quedan?|quedan?)\s+(\d{1,3})\b/i,
  ];
  for (const re of res) { const m = text.match(re); if (m && Number(m[1]) <= 20) return Number(m[1]); }
  return null;
}

async function fetchVariants(url, authName = null) {
  let host = '';
  try { host = new URL(url).host; } catch {}
  const wait = retryUntil.get(host);
  if (wait && wait > Date.now()) return { variants: [], reason: 'cooling down' };

  // A gated shop answers with its login page instead of the product. Use the stored login
  // profile when the site has one — this path used to skip auth, so credentials never arrived.
  if (authName) {
    try {
      const { fetchAuthed } = await import('./auth.mjs');
      const { html } = await fetchAuthed(url, authName);
      const found = extractVariants(html).map((v) => withStatedStock({ label: v.name, price: v.price }, v.soldOut));
      return { variants: found, stock: detectStock(html), left: detectLeft(html), read: true, reason: found.length ? null : 'no sizes on the page (logged in)' };
    } catch (e) {
      return { variants: [], reason: `login failed: ${String(e.message || e).slice(0, 80)}` };
    }
  }

  // Shopify product pages: /products/<handle>.js states availability per size (the HTML often does
  // not, and a size without a stated flag is unknown, not "in stock"). Same one request per product.
  const shopifyProduct = await shopifyProductStock(url, host);
  if (shopifyProduct) return shopifyProduct;

  try {
    await hostTurn(host);
    if (coolingDown(host)) return { variants: [], reason: 'cooling down' };
    const res = await netFetch(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml', 'accept-language': 'en-US,en;q=0.9' },
    });
    if (res.status === 429 || res.status === 503) {
      const retry = Number(res.headers.get('retry-after'));
      coolDown(host, Number.isFinite(retry) && retry > 0 ? retry / 60 : 60);
      return { variants: [], reason: `shop said ${res.status} (rate limited)` };
    }
    if (!res.ok) return { variants: [], reason: `HTTP ${res.status}` };
    const body = await res.text();
    const found = extractVariants(body).map((v) => withStatedStock({ label: v.name, price: v.price }, v.soldOut));
    return { variants: found, stock: detectStock(body), left: detectLeft(body), read: true, reason: found.length ? null : 'no sizes on the page' };
  } catch (e) { return { variants: [], reason: e.message || 'fetch failed' }; }
}

/** Shopify AJAX product endpoint (`/products/<handle>.js`): sizes with stated availability, or null. */
async function shopifyProductStock(url, host) {
  let u;
  try { u = new URL(url); } catch { return null; }
  const m = u.pathname.match(/^(.*\/products\/[^/?#.]+)\/?$/);
  if (!m) return null;
  try {
    await hostTurn(host);
    if (coolingDown(host)) return null;
    const res = await netFetch(`${u.origin}${m[1]}.js`, {
      redirect: 'follow',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { 'user-agent': UA, accept: 'application/json' },
    });
    if (res.status === 429 || res.status === 503) {
      const retry = Number(res.headers.get('retry-after'));
      coolDown(host, Number.isFinite(retry) && retry > 0 ? retry / 60 : 60);
      return { variants: [], reason: `shop said ${res.status} (rate limited)` };
    }
    if (!res.ok || !/json|javascript/i.test(res.headers.get('content-type') || '')) return null;
    const p = await res.json();
    if (!p || !Array.isArray(p.variants)) return null;
    const money = (cents) => (Number.isFinite(Number(cents)) && Number(cents) > 0 ? `${(Number(cents) / 100).toFixed(2).replace('.', ',')} €` : null);
    const variants = p.variants
      .filter((v) => v && v.title && !/^default title$/i.test(v.title))
      .map((v) => withStatedStock({ label: v.title, price: money(v.price) }, v.available === false ? true : v.available === true ? false : undefined));
    const stock = stockOf({ variants }) || (p.available === true ? 'in' : p.available === false ? 'out' : null);
    return { variants, stock, left: null, read: true, reason: variants.length ? null : 'no sizes on the page' };
  } catch { return null; }
}

/** Fill each product's weight ladder by opening its own page, at most `limit` at a time. */
async function enrichVariants(items, perRun = 3, authName = null) {
  // Oldest-first, a few per check: a 28-product shop fills in over a few cycles instead of
  // firing 28 requests at once and getting the whole IP throttled.
  const RETRY_AFTER_FAIL = 10 * 60000;
  const queue = items
    .filter((i) => i.url)
    .filter((i) => !(i.variants && i.variantsAt && Date.now() - i.variantsAt < VARIANTS_TTL))
    .filter((i) => !(i.variantsFailedAt && Date.now() - i.variantsFailedAt < RETRY_AFTER_FAIL))
    .sort((a, b) => (a.variantsAt || 0) - (b.variantsAt || 0))
    .slice(0, perRun);

  for (const it of queue) {
    if (queue.indexOf(it) > 0) await new Promise((r) => setTimeout(r, 2000));
    let h = ''; try { h = new URL(it.url).host; } catch { /* no url */ }
    if (h && coolingDown(h)) break;               // blocked mid-run: stop, do not knock again
    const got = await fetchVariants(it.url, authName);
    if (got.variants && got.variants.length) {
      it.variants = got.variants;
      it.variantsAt = Date.now();
      it.stock = stockOf({ variants: got.variants }) || got.stock || null;
      if (got.left != null) it.left = got.left; else delete it.left;
      delete it.variantsFailedAt;
      delete it.variantsError;
    } else if (got.read) {
      // The page was read and simply has no size choice (Lambo Hash, Sour Grape: one product, one
      // price). That is an answer, not a failure: keep its stock and "only N left", and do not ask
      // again for 6 h. Before 1.38.6 the stock was thrown away (⚪ in /list forever) and the page was
      // re-fetched every 10 minutes as if it had failed.
      it.variants = [];
      it.variantsAt = Date.now();
      it.stock = got.stock || it.stock || null;
      if (got.left != null) it.left = got.left; else delete it.left;
      delete it.variantsFailedAt;
      delete it.variantsError;
    } else {
      it.variantsFailedAt = Date.now();          // do not burn the 6 h TTL on a throttled fetch
      it.variantsError = got.reason || 'not read yet';
    }
    await new Promise((r) => setTimeout(r, 8000)); // one every 8 s: this is what gets us 429'd
  }
}

/**
 * Find the categories a shop organises itself into, so the user ticks boxes instead of pasting
 * one URL per collection. Shopify exposes /collections.json; WooCommerce and everything else get
 * link scraping. Returns [{name, url}] with the shop's own titles when it offers them.
 */
/**
 * Crawl a shop and find where the ITEMS are, at any depth.
 *
 * A shop can be one level (root lists products), two (root → category → products) or three
 * (root → section → subsection → products), and some branches stop early. Guessing by URL shape
 * fails on all of those, so this walks the links and counts products on each page:
 * a page with items and no deeper category links is a leaf worth tracking.
 */
// Pages that are never product sections, whatever their link text says.
const SECTION_WORD = /(fleur|flower|hash|vape|cartouche|extraction|resine|rosin|bundle|pack|smart|deal|cbd|thc|sirop|bonbon|gateau|gummy|gummies|pre-?roll|joint|concentr|edible|boisson|drink|shop|boutique|categorie|category|collection)/i;
const UTILITY = /\/(blog|news|actualites?|about|a-propos|contact|faq|aide|help|legal|mentions|cgv|cgu|conditions|privacy|confidentialite|shipping|livraison|retours?|account|mon-compte|panier|cart|checkout|login|register|wp-|feed|sitemap)\b/i;

/**
 * Crawl a shop and return its real section tree.
 *
 * Hierarchy comes from the URL path (dune-lab.example, /thca, /thca/fleurs), not from link nesting:
 * menus contain "Blog" and "Qui sommes-nous", and nesting them produced a lying tree. Every page is
 * fetched once, its product count measured, and only pages that actually contain items stay.
 */
/**
 * Read any shop and say what it actually is.
 *
 * Shops expose their catalogue in a handful of standard ways. Instead of guessing from HTML for every
 * site, try them in order of how much they can tell us, and remember which one answered:
 *
 *   1. Shopify   /products.json           full products, variants, availability
 *   2. WooCommerce /wp-json/wc/store      products + categories
 *   3. JSON-LD   schema.org ItemList      server-rendered catalogues
 *   4. HTML      product cards + prices   last resort, least reliable
 *
 * The result carries a confidence so the UI can say "this shop told us plainly" vs "we scraped it".
 */
// schema.org ItemList / Product, read from any page. No API, so it works on shops that render
// server-side and publish structured data for Google.
export function parseJsonLd(html, baseUrl = '') {
  const out = [];
  const re = /<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    let data;
    try { data = JSON.parse(m[1]); } catch { continue; }
    const visit = (x) => {
      if (!x) return;
      if (Array.isArray(x)) return x.forEach(visit);
      const t = String(x['@type'] || '');
      if (t.includes('ItemList') && Array.isArray(x.itemListElement)) {
        for (const el of x.itemListElement) {
          const it = el.item || el;
          if (it && it.name) out.push({
            name: String(it.name),
            url: it.url ? new URL(it.url, baseUrl).href : null,
            price: it.offers && it.offers.price ? `${Number(it.offers.price).toFixed(2).replace('.', ',')} €` : null,
          });
        }
      } else if (t === 'Product' && x.name) {
        out.push({
          name: String(x.name),
          url: x.url ? new URL(x.url, baseUrl).href : null,
          price: x.offers && x.offers.price ? `${Number(x.offers.price).toFixed(2).replace('.', ',')} €` : null,
        });
      }
      if (x['@graph']) visit(x['@graph']);
    };
    visit(data);
  }
  return out;
}

// ---------------------------------------------------------------- WooCommerce Store API
// Category pages: /product-category/…/<slug>/ (and the French/German/Spanish equivalents, with or
// without a language prefix such as /en/). The API answers with exact products, stock, and, through
// the variations call, every size with its own price, without opening one product page per item.
const WOO_CAT = /\/(?:product-category|categorie-produit|categorie|produkt-kategorie|kategorie|categoria-producto|categoria)\/((?:[^/?#]+\/)*[^/?#]+)\/?$/i;

export function wooCategorySlug(url) {
  try {
    const m = new URL(url).pathname.match(WOO_CAT);
    return m ? decodeURIComponent(m[1].split('/').filter(Boolean).pop()) : null;
  } catch { return null; }
}

const minor = (prices) => {
  if (!prices || prices.price == null || prices.price === '') return null;
  const n = Number(prices.price) / 10 ** (prices.currency_minor_unit ?? 2);
  return Number.isFinite(n) && n > 0 ? `${n.toFixed(2).replace('.', ',')} €` : null;
};
const decodeHtml = (t) => stripTags(String(t || '')).replace(/&#0?39;|&apos;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#8211;|&ndash;/g, '–').replace(/&#8217;/g, '’').trim();

/**
 * Products of one WooCommerce category (or the whole shop for the shop root), with sizes.
 * Returns null when the shop does not answer as WooCommerce, so the caller falls back to HTML.
 * Before 1.35 this ignored the category and returned the first 100 products of the whole shop.
 */
async function wooStoreItems(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  const lang = (u.pathname.match(/^\/([a-z]{2})(?:\/|$)/) || [])[1];
  const bases = [...(lang ? [`${u.origin}/${lang}/wp-json/wc/store/v1`] : []), `${u.origin}/wp-json/wc/store/v1`];
  const slug = wooCategorySlug(url);
  const isRoot = !slug && (u.pathname === '/' || /^\/(?:[a-z]{2}\/)?(?:shop|boutique|tienda)\/?$/i.test(u.pathname));
  if (!slug && !isRoot) return null;

  for (const api of bases) {
    let catParam = '';
    if (slug) {
      const cats = await getJson(`${api}/products/categories?per_page=100`);
      if (!cats || !Array.isArray(cats.body)) continue;
      const hit = cats.body.find((c) => c.slug === slug)
        || cats.body.find((c) => String(c.permalink || '').replace(/\/+$/, '') === url.split('?')[0].replace(/\/+$/, ''));
      if (!hit) continue;
      catParam = `&category=${hit.id}`;
    }
    const products = [];
    for (let page = 1; page <= 10; page += 1) {
      const got = await getJson(`${api}/products?per_page=100&page=${page}${catParam}`);
      if (!got || !Array.isArray(got.body)) { if (page === 1) products.length = 0; break; }
      products.push(...got.body);
      if (got.body.length < 100) break;
    }
    if (!products.length) { if (catParam) return []; continue; }

    // every size of every variable product, in as few calls as possible (100 ids per call)
    const varIds = products.flatMap((p) => (p.variations || []).map((v) => v.id)).filter(Boolean);
    const byId = new Map();
    for (let i = 0; i < varIds.length; i += 100) {
      const ids = varIds.slice(i, i + 100).join(',');
      const got = await getJson(`${api}/products?type=variation&include=${ids}&per_page=100`);
      if (!got || !Array.isArray(got.body)) break;          // closed on this shop: product pages fill sizes in later
      for (const v of got.body) byId.set(v.id, v);
    }

    return products.map((p) => {
      const terms = new Map();
      for (const a of p.attributes || []) for (const t of a.terms || []) terms.set(t.slug, decodeHtml(t.name));
      const variants = (p.variations || []).map((v) => {
        const label = (v.attributes || []).map((a) => terms.get(a.value) || a.value).filter(Boolean).join(' · ');
        const full = byId.get(v.id);
        if (!full) return null;
        const left = Number.isFinite(full.low_stock_remaining) ? full.low_stock_remaining : null;
        return withStatedStock({ label, price: minor(full.prices), ...(left != null ? { left } : {}) }, full.is_in_stock === false ? true : full.is_in_stock === true ? false : undefined);
      }).filter((v) => v && v.label);
      const complete = variants.length > 0 && variants.length === (p.variations || []).length;
      return {
        name: decodeHtml(p.name),
        url: p.permalink || null,
        price: minor(p.prices),
        stock: p.is_in_stock === false ? 'out' : p.is_in_stock === true ? 'in' : null,
        // the Store API's own "only N left" number (null when the shop does not show it)
        ...(Number.isFinite(p.low_stock_remaining) ? { left: p.low_stock_remaining } : {}),
        ...(complete ? { variants, variantsAt: Date.now() } : {}),
      };
    }).filter((p) => p.name);
  }
  return null;
}

export async function detectShop(url) {
  let origin = '';
  try { origin = new URL(url).origin; } catch { return { error: 'bad url' }; }
  const results = [];

  // 1. Shopify
  try {
    let body = await shopifyJson(`${origin}/products.json?limit=250`).catch(() => null);
    let n = body && Array.isArray(body.products) ? body.products.length : 0;
    if (!n) {
      // Some shops disable /products.json but keep the collection endpoints open.
      const cols = await shopifyJson(`${origin}/collections.json?limit=250`).catch(() => null);
      const handles = cols && Array.isArray(cols.collections) ? cols.collections.map((c) => c.handle).filter(Boolean).slice(0, 8) : [];
      for (const h of handles) {
        const one = await shopifyJson(`${origin}/collections/${h}/products.json?limit=250`).catch(() => null);
        const got = one && Array.isArray(one.products) ? one.products.length : 0;
        if (got) { n = Math.max(n, got); break; }
      }
      if (n) body = { products: new Array(n) };
    }
    results.push({ kind: 'shopify-json', ok: n > 0, items: n, confidence: n ? 'exact' : 'none', note: n ? 'complete catalogue with variants' : 'no products.json' });
  } catch { results.push({ kind: 'shopify-json', ok: false, items: 0, confidence: 'none' }); }

  // 2. WooCommerce Store API
  try {
    const r = await netFetch(`${origin}/wp-json/wc/store/v1/products?per_page=100`, { headers: { accept: 'application/json' } }).catch(() => null);
    const body = r && r.ok ? await r.json().catch(() => null) : null;
    const n = Array.isArray(body) ? body.length : 0;
    results.push({ kind: 'woo-store', ok: n > 0, items: n, confidence: n ? 'exact' : 'none', note: n ? 'store API answers' : 'store API closed' });
  } catch { results.push({ kind: 'woo-store', ok: false, items: 0, confidence: 'none' }); }

  // 3. JSON-LD
  try {
    const html = await fetchPage(url).catch(() => '');
    let n = 0;
    const re = /<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi;
    let m;
    while ((m = re.exec(html))) {
      try {
        const d = JSON.parse(m[1]);
        const arr = Array.isArray(d) ? d : [d];
        for (const x of arr) {
          const t = x && (x['@type'] || '');
          if (String(t).includes('ItemList') && Array.isArray(x.itemListElement)) n += x.itemListElement.length;
          else if (String(t) === 'Product') n += 1;
        }
      } catch {}
    }
    results.push({ kind: 'json-ld', ok: n > 0, items: n, confidence: n ? 'high' : 'none', note: n ? 'schema.org markup' : 'no ItemList/Product markup' });
  } catch { results.push({ kind: 'json-ld', ok: false, items: 0, confidence: 'none' }); }

  // 4. HTML product cards
  try {
    const html = await fetchPage(url).catch(() => '');
    let extracted = 0;
    try { extracted = new Set((extractProducts(html, url).items || []).map((i) => i.name)).size; } catch {}
    results.push({ kind: 'html-cards', ok: extracted > 0, items: extracted, confidence: extracted ? 'low' : 'none', note: extracted ? 'parsed from markup' : 'nothing recognisable' });
  } catch { results.push({ kind: 'html-cards', ok: false, items: 0, confidence: 'none' }); }

  const best = results.filter((r) => r.ok).sort((a, b) => b.items - a.items)[0] || null;
  return { origin, best, results };
}

// One login per shop: if this section has no profile of its own, borrow the one used by any other
// section on the same host. Credentials stay in one place instead of being repeated per section.
export function inheritedAuth(site, allSites = []) {
  try {
    const host = new URL(site.url).host;
    const sibling = allSites.find((x) => x.id !== site.id && x.auth && new URL(x.url).host === host);
    return sibling ? sibling.auth : null;
  } catch { return null; }
}

export async function discoverTree(startUrl, opts = {}) {
  const maxPages = Math.min(Math.max(Number(opts.maxPages) || 18, 1), 40);
  const maxDepth = Math.min(Math.max(Number(opts.maxDepth) || 3, 1), 4);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  let start;
  try { start = new URL(startUrl); } catch { return { tree: null, leaves: [], pages: 0, via: 'none' }; }
  const { betterLabel, isCallToAction, labelFromUrl, categoryQuery } = await import('./catalog/index.mjs');
  // limegrove.example and www.limegrove.example are one shop: links to either count as the same site.
  const bare = (h) => h.replace(/^www\./, '');
  const host = start.host;
  const basePath = start.pathname.replace(/\/+$/, '');

  const norm = (href) => {
    try {
      const u = new URL(href, start.origin);
      if (!/^https?:$/.test(u.protocol) || bare(u.host) !== bare(host)) return null;
      if (/\.(jpg|jpeg|png|webp|svg|pdf|zip|css|js|xml)$/i.test(u.pathname)) return null;
      if (/\/(product|produit)\/[^/]+/i.test(u.pathname)) return null;
      if (UTILITY.test(u.pathname)) return null;
      if (/[?&](add-to-cart|orderby|filter)/i.test(u.search)) return null;
      // Keep the query when it names a category (gbox.example/?shop_cat=flowers): dropping it made
      // every category the same root page. Other parameters (tracking, sorting, language) go.
      const keep = new URLSearchParams();
      for (const [k, v] of u.searchParams) if (categoryQuery(`${u.origin}/?${k}=x`)) keep.set(k, v);
      const q = keep.toString();
      return `${start.origin}${u.pathname.replace(/\/+$/, '') || '/'}${q ? `?${q}` : ''}`;
    } catch { return null; }
  };

  const toVisit = new Map();                  // url → label
  const rootUrl = norm(start.href);
  toVisit.set(rootUrl, host.replace(/^www\./, ''));
  const seen = new Set();
  const labels = new Map();                   // url → best label seen on any page
  let firstHtml = '';
  const pagesFound = [];

  while (toVisit.size && pagesFound.length < maxPages) {
    const [url, label] = toVisit.entries().next().value;
    toVisit.delete(url);
    if (seen.has(url)) continue;
    seen.add(url);
    if (seen.size > 1) await sleep(600);

    let html = '';
    try { html = await fetchPage(url, opts.auth || null); } catch { continue; }
    if (!html) continue;
    if (!firstHtml) {
      firstHtml = html;                          // the shop's name comes from its first page
      const { isLoginPage } = await import('./auth.mjs');
      if (isLoginPage(html)) {
        const e = new Error(opts.auth ? `still the login page after logging in with "${opts.auth}"` : 'this shop shows a login page — pick its login profile and scan again');
        e.code = opts.auth ? 'LOGIN_FAILED' : 'LOGIN_REQUIRED';
        throw e;
      }
    }

    let items = 0;
    try {
      // Distinct product names, not raw rows: a product page with four sizes is ONE item, while a
      // category page with four products is four. Otherwise every product looked like a section.
      const got = extractProducts(html, url).items || [];
      items = new Set(got.map((it) => String(it.name || '').toLowerCase().trim())).size;
    } catch {}

    const path = new URL(url).pathname.replace(/\/+$/, '');
    const depth = path.split('/').filter(Boolean).length - basePath.split('/').filter(Boolean).length;
    // A single product page often shows one product with several sizes and sits under a section
    // URL that has no list of its own. Treat it as a section only when the path reads like one
    // (fleurs, hash, vapes, extractions, bundles…) or it holds several distinct products.
    // Judge by the last path segment: /fleurs-thca/gelato-41.html is a product inside the fleurs
    // section, while /achat-thca-fleurs-thca.html is the section itself.
    const lastSeg = path.split('/').filter(Boolean).pop() || '';
    const isProductPath = /\.html?$/i.test(lastSeg) && path.split('/').filter(Boolean).length > 1;
    // ?shop_cat=extracts IS a section, whatever its path: the query names it.
    const byQuery = !!categoryQuery(url);
    const looksLikeSection = byQuery || (!isProductPath && (SECTION_WORD.test(lastSeg) || items >= 8));
    const isHome = !path && !new URL(url).search;     // the home page lists "featured", not a category
    if (items > 0 && looksLikeSection && !isHome) {
      pagesFound.push({ url, name: label || path.split('/').pop() || url, items, depth: Math.max(0, depth) });
    }

    if (depth < maxDepth) {
      const re = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]{0,140}?)<\/a>/gi;
      let m;
      while ((m = re.exec(html))) {
        const abs = norm(m[1]);
        if (!abs) continue;
        const text = stripTags(m[2]).replace(/\s+/g, ' ').trim().slice(0, 50);
        if (!text) continue;
        // Every link to a page votes for its name; a banner's "J'en profite →" loses to the menu's word.
        labels.set(abs, betterLabel(labels.get(abs), text, abs));
        if (seen.has(abs) || toVisit.has(abs)) continue;
        toVisit.set(abs, text);
      }
    }
  }

  // Assemble the tree from URL paths only.
  const rootNode = { url: rootUrl, name: host.replace(/^www\./, ''), items: 0, depth: 0, children: [] };
  const byPath = new Map([['', rootNode]]);
  const ensure = (page) => {
    // A query-string category (/?shop_cat=flowers) is its own node under the path it sits on;
    // building from the path alone folded every one of them into the root.
    if (new URL(page.url).search) {
      const node = { url: page.url, name: page.name, items: page.items, depth: 1, children: [] };
      rootNode.children.push(node);
      return node;
    }
    const parts = new URL(page.url).pathname.split('/').filter(Boolean);
    let acc = '';
    let parent = rootNode;
    for (let i = 0; i < parts.length; i++) {
      acc += `/${parts[i]}`;
      let node = byPath.get(acc);
      if (!node) {
        node = { url: `${start.origin}${acc}`, name: parts[i].replace(/-/g, ' '), items: 0, depth: i + 1, children: [] };
        byPath.set(acc, node);
        parent.children.push(node);
      }
      parent = node;
    }
    parent.items = Math.max(parent.items, page.items);
    parent.name = page.name || parent.name;
    return parent;
  };
  for (const page of pagesFound) {
    const best = labels.get(page.url) || page.name;
    page.name = best && !isCallToAction(best) ? best : labelFromUrl(page.url) || page.name;
    ensure(page);
  }

  const prune = (n) => {
    // If this page already lists products, everything below it is a product detail page —
    // "Gelato 41", "Larry OG" are items, not sections.
    if (n.items > 0) { n.children = []; return; }
    n.children = n.children.filter((c) => { prune(c); return c.items > 0 || c.children.length > 0; });
    n.children.sort((a, b) => b.items - a.items || a.name.localeCompare(b.name));
  };
  prune(rootNode);
  rootNode.items = Math.max(rootNode.items, 0);

  const leaves = pagesFound.map((p) => ({ url: p.url, name: p.name, depth: p.depth, items: p.items }));
  const { siteNameOf, detectLang } = await import('./catalog/index.mjs');
  return { tree: rootNode.children.length ? rootNode : null, leaves, pages: seen.size, via: 'crawl',
    siteName: siteNameOf(firstHtml, start.href), lang: detectLang(firstHtml, start.href) };
}

/**
 * A crawl result in the same shape as discoverShopTree: bot-ready names (prefix + category),
 * shortcuts and languages. Before 1.38.2 a crawled page kept the first link text that pointed at
 * it, so a banner button became a watch called "J'en profite →".
 */
export async function shopFromCrawl(crawl, url, opts = {}) {
  const { nameTree, siteNameOf, shopPrefix, urlLang, detectLang, isCallToAction, labelFromUrl } = await import('./catalog/index.mjs');
  const siteName = opts.siteName || (crawl && crawl.siteName) || siteNameOf('', url);
  const prefix = (opts.prefix || shopPrefix(siteName)).toUpperCase();
  const lang = opts.lang || (crawl && crawl.lang) || detectLang('', url);
  let id = 0;
  const conv = (n) => ({
    id: `k${++id}`, label: n.items > 0 && isCallToAction(n.name) ? labelFromUrl(n.url) : n.name, url: n.items > 0 ? n.url : null, count: n.items || undefined,
    lang: n.items > 0 ? (urlLang(n.url) || lang) : undefined,
    children: (n.children || []).map(conv),
  });
  const nodes = crawl && crawl.tree ? crawl.tree.children.map(conv) : [];
  nameTree(nodes, { prefix, lang });
  const langs = new Set();
  const walk = (l) => { for (const n of l) { if (n.url) langs.add(n.lang); walk(n.children); } };
  walk(nodes);
  return { via: `crawl · ${crawl ? crawl.pages : 0} pages`, siteName, prefix, lang, langs: [...langs], nodes };
}

export async function discoverCollections(url) {
  let origin = '';
  let host = '';
  let pathName = '/';
  try { const u = new URL(url); origin = u.origin; host = u.host; pathName = u.pathname || '/'; } catch { return { categories: [], via: 'none' }; }
  const out = new Map();

  const add = (name, href) => {
    try {
      const abs = new URL(href, origin).href;
      if (!/^https?:/.test(abs)) return;
      if (new URL(abs).host !== host) return;
      if (!/\/(collections|product-cat|product-category|categoria|kategorie|acheter-[a-z0-9-]+|shop|boutique|produit)\b/i.test(abs)) return;
      const clean = abs.split('?')[0].replace(/\/+$/, '');
      if (out.has(clean)) return;
      out.set(clean, { name: String(name || '').replace(/\s+/g, ' ').trim() || clean.split('/').pop(), url: clean });
    } catch { /* unparsable href */ }
  };

  // A specific category page is not the shop root: the useful answer is the links on that page,
  // not the shop's whole catalogue. Scrape first, fall back to the platform APIs.
  const isRoot = !pathName || pathName === '/';
  let pageHtml = '';
  if (!isRoot) {
    try {
      const html = await fetchPage(url).catch(() => '');
      pageHtml = html || '';
      const re = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]{0,120}?)<\/a>/gi;
      let m;
      while ((m = re.exec(html))) {
        const text = stripTags(m[2]).replace(/\s+/g, ' ').trim();
        if (!text || text.length > 60) continue;
        add(text, m[1]);
      }
    } catch { /* page unreachable */ }
    if (out.size >= 2) {
      return { categories: [...out.values()].sort((a, b) => a.name.localeCompare(b.name)), via: 'links' };
    }
    // A shop with no category pages can still have grades ("Top Shelf", "AAAA+", "Small Bud").
    // They live in the product names, so they can be offered as categories that filter this page.
    const facets = (() => {
      try {
        const parsed = extractProducts(pageHtml, url).items || [];
        const seen = new Set();
        for (const it of parsed) for (const f of deriveFacets(it.name, it.url)) seen.add(f);
        return [...seen];
      } catch { return []; }
    })();
    if (facets.length >= 2) {
      return {
        categories: facets.map((f) => ({ name: f, url, facet: f, count: 0 })),
        via: 'facets',
      };
    }
  }

  // 1. Shopify's own catalogue of collections (titles included, no scraping needed)
  try {
    const res = await netFetch(`${origin}/collections.json?limit=250`, { headers: { 'user-agent': UA, accept: 'application/json' } });
    if (res.ok) {
      const data = await res.json();
      for (const c of data.collections || []) add(c.title, `/collections/${c.handle}`);
      if (out.size) return { categories: [...out.values()], via: 'collections.json' };
    }
  } catch { /* not Shopify, or blocked */ }

  // 2. WooCommerce's public Store API lists real product categories with their permalinks.
  //    Bilingual shops return the same category twice (/product-category/x and /en/...); keep
  //    the shorter path (the default language) and carry the product count along.
  try {
    const res = await netFetch(`${origin}/wp-json/wc/store/v1/products/categories?per_page=100`,
      { headers: { 'user-agent': UA, accept: 'application/json' } });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data)) {
        const byId = new Map(data.map((c) => [c.id, c]));
        const items = [];
        for (const c of data) {
          if (!c || !c.permalink) continue;
          const clean = String(c.permalink).split('?')[0].replace(/\/+$/, '');
          const name = String(c.name || '').trim();
          if (!name) continue;
          items.push({
            name,
            url: clean,
            count: Number(c.count) || 0,
            parent: c.parent || 0,
            parentName: c.parent && byId.get(c.parent) ? String(byId.get(c.parent).name) : null,
            lang: /\/en\//.test(clean) ? 'en' : 'fr',
          });
        }
        // English duplicates mirror the French list; keep the French entry unless it is the
        // only one, so the menu is not doubled.
        const byName = new Map();
        for (const it of items) {
          const key = it.name.toLowerCase();
          const prev = byName.get(key);
          if (!prev) { byName.set(key, it); continue; }
          const better = prev.lang === 'fr' ? prev : (it.lang === 'fr' ? it : (it.count > prev.count ? it : prev));
          byName.set(key, better);
        }
        const list = [...byName.values()];
        for (const it of list) out.set(it.url, it);
        // parents before children, children indented by the dashboard
        list.sort((a, b) => (a.parentName || '').localeCompare(b.parentName || '') || a.name.localeCompare(b.name));
        if (out.size) return { categories: list, via: 'woo-categories' };
      }
    }
  } catch { /* not Woo, or the API is closed */ }

  // 3. Link scraping fallback (root, or a page with fewer than two links)
  // 3. Link scraping on the page the user pasted
  try {
    const html = await fetchPage(url).catch(() => '');
    const re = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]{0,120}?)<\/a>/gi;
    let m;
    while ((m = re.exec(html))) {
      const text = stripTags(m[2]).replace(/\s+/g, ' ').trim();
      if (!text || text.length > 60) continue;
      add(text, m[1]);
    }
  } catch { /* page unreachable */ }

  return { categories: [...out.values()].sort((a, b) => a.name.localeCompare(b.name)), via: out.size ? 'links' : 'none' };
}

export function slugifyName(t) {
  return String(t || 'site').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'site';
}

const RETRY_AFTER_ERROR_MS = 10 * 60000;
const LOW_STOCK = Number(process.env.SITES_LOW_STOCK || 3);
const RETIRED_DAYS = 90;
const sizeKey = (v) => String((v && (v.label || v.name)) || '').toLowerCase().replace(/\s+/g, ' ').trim();

function stockMoves(site, previous, diff, now) {
  diff.backInStock = [];
  diff.soldOut = [];
  diff.sizesOut = [];
  diff.sizesIn = [];
  diff.lowStock = [];
  const retired = site.retired || {};

  // listed again after disappearing: back in stock
  diff.added = (diff.added || []).filter((p) => {
    const k = productIdentity(p);
    if (!retired[k]) return true;
    diff.backInStock.push({ name: p.name, price: p.price, url: p.url, relisted: true });
    delete retired[k];
    return false;
  });
  // no longer listed: out of stock, remembered so its return is recognised
  for (const p of diff.removed || []) {
    retired[productIdentity(p)] = { name: p.name, url: p.url || null, at: now };
    diff.soldOut.push({ name: p.name, price: p.price, url: p.url, unlisted: true });
  }
  diff.removed = [];

  for (const p of site.products) {
    const old = previous.get(productIdentity(p));
    if (!old) continue;
    // whole product
    const was = stockOf(old); const now = stockOf(p);
    if (was && now && was !== now) {
      (now === 'in' ? diff.backInStock : diff.soldOut).push({ name: p.name, price: p.price, url: p.url });
    }
    const productOut = now === 'out';
    // sizes: only when both checks actually read the sizes
    // (a ladder kept from the last check is the same array; a freshly read one is a new array)
    if (Array.isArray(old.variants) && Array.isArray(p.variants) && old.variants !== p.variants) {
      const before = new Map(old.variants.map((v) => [sizeKey(v), v]));
      const out = [];
      const back = [];
      for (const v of p.variants) {
        const o = before.get(sizeKey(v));
        if (!o) continue;
        // only flags both checks actually stated: unknown → sold out is not a change
        if (o.soldOut === false && v.soldOut === true) out.push(v.label);
        if (o.soldOut === true && v.soldOut === false) back.push(v.label);
        // low stock per size
        if (v.soldOut !== true && v.left != null && v.left <= LOW_STOCK && !(o.left != null && o.left <= LOW_STOCK)) {
          diff.lowStock.push({ name: p.name, url: p.url, size: v.label, left: v.left });
        }
      }
      const remaining = p.variants.filter((v) => v.soldOut === false).map((v) => v.label);
      const wasOut = was === 'out';
      if (out.length && !productOut) diff.sizesOut.push({ name: p.name, url: p.url, sizes: out, remaining });
      if (back.length && !(wasOut && now === 'in')) diff.sizesIn.push({ name: p.name, url: p.url, sizes: back, remaining });
    }
    // low stock for the whole product (shops without sizes, or page small print)
    if (!productOut && p.left != null && p.left <= LOW_STOCK && !(old.left != null && old.left <= LOW_STOCK)
      && !diff.lowStock.some((x) => x.name === p.name)) {
      diff.lowStock.push({ name: p.name, url: p.url, size: null, left: p.left });
    }
  }

  for (const [k, v] of Object.entries(retired)) if (now - (v.at || 0) > RETIRED_DAYS * 86400e3) delete retired[k];
  if (Object.keys(retired).length) site.retired = retired; else delete site.retired;
}

export async function checkSite(site, opts = {}) {
  const authName = site.auth || inheritedAuth(site, opts.allSites || []);
  let items = null;
  let via = 'none';
  const adapter = site.adapter || null;
  if (adapter === 'json-ld') {
    const html = await fetchPage(site.url, authName).catch(() => '');
    const got = parseJsonLd(html, site.url);
    if (got.length) { items = got; via = 'json-ld'; }
  }
  // WooCommerce category pages go through the Store API whether or not an adapter was chosen:
  // it gives every product with stock and sizes in a few requests (Dune-Lab: no more "sizes pending").
  if (!items && !authName && (adapter === 'woo-store' || wooCategorySlug(site.url))) {
    const got = await wooStoreItems(site.url);
    if (got && got.length) { items = got; via = 'woo-store'; }
  }
  if (!items) {
    const json = await shopifyJson(site.url).catch(() => null);
    if (json && json.length) { items = json; via = 'shopify-json'; }
  }
  if (!items) {
    const html = await fetchPage(site.url, authName);
    const parsed = extractProducts(html, site.url);
    items = parsed.items;
    via = parsed.via;
  }

  // Facets belong to the items just fetched. They used to be attached to the STORED copy only,
  // so a shelf-pinned site ("Top Shelf") filtered the fresh list on a field it never had:
  // it reported 0 items while diffing, storing and alerting on the whole page.
  for (const it of items) {
    const f = deriveFacets(it.name, it.url);
    if (f.length) it.facets = f; else delete it.facets;
  }
  if (site.facet) items = items.filter((it) => (it.facets || []).some((f) => sameFacet(f, site.facet)));

  const now = Date.now();
  if (!items.length) {
    site.error = site.facet ? `no products tagged "${site.facet}" (${via})` : `no products found (${via})`;
    site.lastChecked = now;
    site.retryAt = now + RETRY_AFTER_ERROR_MS;
    return { changed: false, first: false, diff: null, via, count: 0, error: site.error };
  }

  const prev = site.products || [];
  const first = prev.length === 0;

  // A shop that serves half a page once (cache, maintenance, a 200 "please wait" page) must not
  // announce 40 products as gone and then 40 as new. Hold, look again in 15 minutes, and only
  // report the drop if it is still there.
  const dropped = !first && prev.length >= 6 && items.length < prev.length * 0.5;
  if (dropped && !site.dropSeenAt) {
    site.dropSeenAt = now;
    site.lastChecked = now;
    site.retryAt = now + 15 * 60000;
    site.error = `only ${items.length} of ${prev.length} products this time; checking again before reporting removals`;
    return { changed: false, first: false, diff: null, via, count: prev.length, held: true, error: site.error };
  }
  delete site.dropSeenAt;

  const diff = diffProducts(prev, items);
  const previous = new Map(prev.map((p) => [productIdentity(p), p]));
  site.products = items.map((p) => {
    const old = previous.get(productIdentity(p));
    // Sizes that came with the listing (Shopify JSON, Woo API) are fresh; keep them. They used to
    // be replaced by the old stored ladder, so stock changes from the JSON never reached anyone.
    const fresh = Array.isArray(p.variants) && p.variants.length && p.variantsAt;
    const out = {
      name: p.name, price: p.price, weight: p.weight || null, url: p.url || null,
      variants: fresh ? p.variants : (old && old.variants ? old.variants : null),
      variantsAt: fresh ? p.variantsAt : (old && old.variantsAt ? old.variantsAt : 0),
      stock: p.stock || (old && old.stock) || null,
    };
    if (p.priceMax) out.priceMax = p.priceMax;
    if (p.left != null) out.left = p.left;
    else if (!fresh && old && old.left != null) out.left = old.left;
    if (p.facets) out.facets = p.facets;
    if (!fresh && old && old.variantsFailedAt) { out.variantsFailedAt = old.variantsFailedAt; out.variantsError = old.variantsError; }
    return out;
  });

  if (site.deep) {
    // Shopify JSON and the Woo API already gave every size and its stock: "sizes" must not throw
    // that away and open 10 product pages (that is what got GV blocked). On those shops the product
    // page is only read for "only N left", one or two per check.
    const fromFeed = via === 'shopify-json' || via === 'woo-store';
    if (opts.refreshVariants && !fromFeed) {
      for (const p of site.products) { delete p.variantsAt; delete p.variantsFailedAt; delete p.variantsError; }
    }
    if (fromFeed && opts.perRun) opts = { ...opts, perRun: Math.min(opts.perRun, 2) };
    // A newly added shop with 14 products and one ladder per check took 14 checks (≈70 h at 300 min)
    // to show sizes — "sizes pending" for days. Products that never had a ladder are read up to 10
    // per check (8 s apart); after that, one refresh per check keeps the 6 h TTL rolling.
    const missing = site.products.filter((p) => p.url && !p.variantsAt && !(p.variants && p.variants.length) && !p.variantsError).length;
    const perRun = opts.perRun || (missing > 1 ? Math.min(missing, 10) : 1);
    await enrichVariants(site.products, perRun, authName);
  }

  // Stock, after sizes were refreshed: this is what people actually wait for.
  //  - a product that disappears from the listing is reported OUT OF STOCK (shops hide sold-out
  //    items), and remembered; when it is listed again it is BACK IN STOCK, not "new"
  //  - a size that sells out ("10g") is reported with the sizes still available, and when it returns
  //  - "only N left" (Woo API, or the product page's small print) is reported once when it gets low
  if (!first) stockMoves(site, previous, diff, now);

  const changed = !first && !isEmptyChange(diff);
  site.lastDiff = isEmptyChange(diff) ? null : diff;
  site.lastChange = changed ? now : site.lastChange || 0;
  site.count = site.products.length;
  site.via = via;
  site.error = null;
  delete site.retryAt;
  site.lastChecked = now;
  return { changed, first, diff, via, count: site.products.length };
}

/**
 * Telegram message for a change (parse_mode HTML), or null when there is nothing worth sending.
 * Every shop-supplied string is escaped: a product called "Runtz <3" or "A&B" used to make
 * Telegram reject the whole message, and the change was already saved, so it was never sent.
 */
export function changeMessage(site, result) {
  if (!result || !result.changed) return null;
  const d = result.diff;
  const lines = [`🔔 <b>${escapeHtml(site.name)}</b>`, `<a href="${escapeHtml(site.url)}">${escapeHtml(site.url.replace(/^https?:\/\//, ''))}</a>`];
  const label = (p) => {
    const x = describeProduct({ name: p.name, url: p.url || '' });
    const tags = [x.grade, x.format, x.process, x.cannabinoid].filter(Boolean).join(' · ');
    const name = escapeHtml(x.name || p.name);
    const linked = p.url ? `<a href="${escapeHtml(p.url)}">${name}</a>` : name;
    return tags ? `${linked} <i>${escapeHtml(tags)}</i>` : linked;
  };
  const section = (list, head, fmt) => {
    if (!list || !list.length) return;
    lines.push('', `${head} (${list.length})`);
    list.slice(0, 8).forEach((p) => lines.push(fmt(p)));
    if (list.length > 8) lines.push(`  … ${list.length - 8} more`);
  };
  const sizes = (list) => list.map(escapeHtml).join(', ');
  section(d.added, '🆕 new', (p) => `  + ${label(p)}${p.price ? ` — ${escapeHtml(p.price)}` : ''}`);
  section(d.backInStock, '🟢 back in stock', (p) => `  ↺ ${label(p)}${p.price ? ` — ${escapeHtml(p.price)}` : ''}`);
  section(d.sizesIn, '🟢 sizes back', (p) => `  ↺ ${label(p)}: ${sizes(p.sizes)} back${p.remaining && p.remaining.length ? ` · available: ${sizes(p.remaining)}` : ''}`);
  section(d.updated, '💸 price', (p) => `  ${p.direction === 'down' ? '↓' : '↑'} ${label(p)}: ${escapeHtml(p.oldPrice)} → ${escapeHtml(p.newPrice)}`);
  section(d.lowStock, '🔻 low stock', (p) => `  ! ${label(p)}${p.size ? ` ${escapeHtml(p.size)}` : ''} — ${p.left} left`);
  section(d.sizesOut, '🔴 sizes sold out', (p) => `  × ${label(p)}: ${sizes(p.sizes)} sold out${p.remaining && p.remaining.length ? ` · still: ${sizes(p.remaining)}` : ''}`);
  section(d.soldOut, '🔴 sold out', (p) => `  × ${label(p)}${p.unlisted ? ' <i>(no longer listed)</i>' : ''}`);
  section(d.removed, '❌ gone', (p) => `  − ${label(p)}`);
  return lines.join('\n');
}

/**
 * The shop's real category tree with bot-ready names, from its own menu plus the platform API.
 * One or two requests instead of crawling 18 pages. See lib/catalog/README.md.
 */
export async function discoverShopTree(url, opts = {}) {
  const { discoverShop } = await import('./catalog/index.mjs');
  let origin;
  try { origin = new URL(url).origin; } catch { throw new Error('bad url'); }
  // the home page carries the full menu even when a category URL was pasted
  const html = await fetchPage(`${origin}/`, opts.auth || null);
  // A login wall (gbox.example) has no menu: say so, instead of an empty tree or a crawl of the login page.
  const { isLoginPage } = await import('./auth.mjs');
  if (isLoginPage(html)) {
    const e = new Error(opts.auth
      ? `still the login page after logging in with "${opts.auth}" — check that profile in Settings → Site logins`
      : 'this shop shows a login page — pick its login profile and scan again');
    e.code = opts.auth ? 'LOGIN_FAILED' : 'LOGIN_REQUIRED';
    throw e;
  }
  let collections = null;
  let wooCategories = null;
  const sj = await getJson(`${origin}/collections.json?limit=250`);
  if (sj && sj.body && Array.isArray(sj.body.collections)) collections = sj.body.collections;
  if (!collections) {
    const w = await getJson(`${origin}/wp-json/wc/store/v1/products/categories?per_page=100`);
    if (w && Array.isArray(w.body)) wooCategories = w.body;
  }
  const shop = discoverShop(html, `${origin}/`, { collections, wooCategories, prefix: opts.prefix, lang: opts.lang });
  return { via: shop.via, siteName: shop.siteName, prefix: shop.prefix, lang: shop.lang, langs: shop.langs, nodes: shop.nodes };
}
