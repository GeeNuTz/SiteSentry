// Sites engine inside the bot — SiteSentry's extraction/diff, driven by the bot itself.
// Storage is one JSON file so the dashboard, the scheduler and a restart all agree.
import { readFileSync, writeFileSync, mkdirSync, renameSync, existsSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';
import { extractProducts, extractVariants, detectStock, stripTags, deriveFacets } from './vendor/extract.mjs';
import { diffProducts, isEmptyChange } from './vendor/diff.mjs';

const TIMEOUT_MS = Number(process.env.SITE_TIMEOUT_MS || 20000);
// A normal browser UA: a bot-ish string gets 403/429 from Shopify and Cloudflare.
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

export function loadSites(file) {
  let raw;
  try { raw = readFileSync(file, 'utf8'); } catch { return { sites: [] }; }   // absent: fine
  try { return JSON.parse(raw); }
  catch (e) {
    // A truncated sites.json used to be replaced by an empty one on the next save — silently erasing
    // every shop and its history. Keep the evidence and refuse to continue.
    const bad = `${file}.corrupt-${Date.now()}.bak`;
    try { writeFileSync(bad, raw); } catch { /* best effort */ }
    throw new Error(`sites.json is not valid JSON (${e.message}); the original was saved as ${bad}`);
  }
}

export function saveSites(file, data) {
  mkdirSync(dirname(file), { recursive: true });
  // Atomic: a scrape finishing mid-write (or a power cut) must not leave a truncated
  // sites.json — that file is the only record of what each shop looked like last time.
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
    renameSync(tmp, file);
  } catch (err) {
    try { if (existsSync(tmp)) unlinkSync(tmp); } catch {}
    throw err;
  }
}

function slug(url, name) {
  return (name || url).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
}

export function makeShortcut(name, url) {
  const base = String(name || url || 'site').toLowerCase().replace(/[^a-z0-9]+/g, '');
  return (base.slice(0, 4) || 'site');
}

export function addSite(data, { url, name, intervalMinutes = 60, chatId, deep = true, auth = null, facet = null }) {
  if (!/^https?:\/\//i.test(url || '')) throw new Error('url must start with http(s)://');
  // A facet-pinned site shares the page with its parent, so the id must include the facet.
  const id = slug(url, facet ? `${name || ''}-${facet}` : name) || `site-${data.sites.length + 1}`;
  if (data.sites.some((s) => s.id === id)) throw new Error(`already tracked: ${id}`);
  data.sites.push({
    id, url, name: name || url,
    shortcut: makeShortcut(name || url, url),
    deep: deep !== false, auth: auth || null, intervalMinutes: Math.max(MIN_INTERVAL_MINUTES, Number(intervalMinutes) || MIN_INTERVAL_MINUTES),
    enabled: true, chatId: chatId || null, lastChecked: 0, count: 0, error: null, products: [],
    facet: facet || null,
  });
  return data;
}

export function removeSite(data, id) {
  const before = data.sites.length;
  data.sites = data.sites.filter((s) => s.id !== id);
  return before !== data.sites.length;
}

// Five hours between checks: anything faster is noise (and gets shops to throttle us).
export const MIN_INTERVAL_MINUTES = 300;

export function dueSites(data, now = Date.now()) {
  // A failed check must not cost a whole interval: a shop that answered 429 should be retried
  // soon, not five hours later. `retryAt` is set by checkSite and cleared on success.
  return data.sites.filter((s) => {
    if (s.enabled === false) return false;
    if (s.retryAt && now >= s.retryAt) return true;
    return (s.lastChecked || 0) + Math.max(1, s.intervalMinutes) * 60000 <= now;
  });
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
  const res = await fetch(j, {
    redirect: 'follow',
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { 'user-agent': UA, accept: 'application/json' },
  });
  if (!res.ok) return null;
  const body = await res.json().catch(() => null);
  if (!body || !Array.isArray(body.products)) return null;
  return body.products.map((p) => {
    const vs = p.variants || [];
    // Shopify's collection JSON carries availability per variant, so the ladder AND the stock
    // state arrive without opening a single product page — which is what the shop throttles.
    const variants = vs.map((v) => ({
      label: v.title,
      price: `${Number(v.price).toFixed(2).replace('.', ',')} €`,
      soldOut: v.available === false,
    }));
    const allOut = variants.length > 0 && variants.every((v) => v.soldOut);
    const anyIn = variants.some((v) => !v.soldOut);
    const inStock = variants.find((v) => !v.soldOut) || variants[0] || null;
    return {
      name: p.title,
      price: inStock ? inStock.price : (variants[0] ? variants[0].price : null),
      weight: inStock ? inStock.label : (vs[0] ? vs[0].title : null),
      url: `https://${new URL(url).host}/products/${p.handle}`,
      variants,
      variantsAt: Date.now(),          // complete from JSON: do not spend a product fetch on it
      stock: allOut ? 'out' : (anyIn ? 'in' : null),
    };
  });
}

import { netFetch } from './net.mjs';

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
    throw new Error(`cooling down until ${new Date(wait).toISOString().slice(11, 16)} UTC after the shop rate-limited us`);
  }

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
    const mins = Number.isFinite(retry) && retry > 0 ? retry / 60 : 30;
    coolDown(host, mins);
    const until = new Date(Date.now() + mins * 60000).toISOString().slice(11, 16);
    throw new Error(`HTTP ${res.status} — rate limited until ${until} UTC`);
  }
  if (res.status === 403 || res.status === 401) {
    // Cloudflare challenge: our UA is not enough, the page wants a real browser.
    coolDown(host, 360);
    throw new Error(`HTTP ${res.status} — the shop blocks automated requests (retry in 6 h)`);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

/**
 * Check one site and mutate it with the new state.
 * @returns {{changed:boolean, first:boolean, diff:object, via:string, count:number}}
 */
const VARIANTS_TTL = Number(process.env.VARIANTS_TTL_MS || 6 * 3600 * 1000);

// Host cooldowns survive a restart: a shop that told us 429 does not want to hear from us in 10 s.
const BACKOFF_FILE = new URL('../data/backoff.json', import.meta.url).pathname;
function loadBackoff() {
  try {
    const raw = JSON.parse(readFileSync(BACKOFF_FILE, 'utf8'));
    const now = Date.now();
    return new Map(Object.entries(raw).filter(([, until]) => Number(until) > now));
  } catch { return new Map(); }
}
const retryUntil = loadBackoff();
function saveBackoff() {
  try {
    const out = {};
    for (const [host, until] of retryUntil) if (until > Date.now()) out[host] = until;
    mkdirSync(dirname(BACKOFF_FILE), { recursive: true });
    writeFileSync(BACKOFF_FILE, JSON.stringify(out, null, 2));
  } catch { /* best effort */ }
}
export function coolDown(host, minutes) {
  retryUntil.set(host, Date.now() + minutes * 60000);
  saveBackoff();
}
export function coolingDown(host) {
  const until = retryUntil.get(host);
  return until && until > Date.now() ? until : null;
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
      const found = extractVariants(html).map((v) => ({ label: v.name, price: v.price, soldOut: !!v.soldOut }));
      return { variants: found, stock: detectStock(html), reason: found.length ? null : 'no sizes on the page (logged in)' };
    } catch (e) {
      return { variants: [], reason: `login failed: ${String(e.message || e).slice(0, 80)}` };
    }
  }

  try {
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
    const found = extractVariants(body).map((v) => ({ label: v.name, price: v.price, soldOut: !!v.soldOut }));
    return { variants: found, stock: detectStock(body), reason: found.length ? null : 'no sizes on the page' };
  } catch (e) { return { variants: [], reason: e.message || 'fetch failed' }; }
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
    const got = await fetchVariants(it.url, authName);
    if (got.variants && got.variants.length) {
      it.variants = got.variants;
      it.variantsAt = Date.now();
      it.stock = got.stock || null;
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

export async function checkSite(site, opts = {}) {
  // Prefer the shop's own JSON for collection pages; fall back to scraping the HTML.
  let items = null;
  let via = 'none';
  const json = await shopifyJson(site.url).catch(() => null);
  if (json && json.length) { items = json; via = 'shopify-json'; }
  if (!items) {
    const html = await fetchPage(site.url, site.auth);
    const parsed = extractProducts(html, site.url);
    items = parsed.items;
    via = parsed.via;
  }
  if (!items.length) { site.error = `no products found (${via})`; site.lastChecked = Date.now(); site.retryAt = Date.now() + RETRY_AFTER_ERROR_MS; return { changed: false, first: false, diff: null, via, count: 0, error: site.error }; }
  // Facets must exist on the FRESH items before anything looks at them: they were only attached to
  // site.products later, so a shelf-pinned site compared an empty facet list and counted 0.
  for (const it of items) {
    const f = deriveFacets(it.name, it.url);
    if (f.length) it.facets = f; else delete it.facets;
  }
  // A site may be pinned to one shelf ("Top Shelf", "AAAA+"). Filter first so the diff only ever
  // sees what this site tracks.
  if (site.facet) items = items.filter((it) => (it.facets || []).includes(site.facet));

  const prev = site.products || [];
  const diff = diffProducts(prev, items);
  const first = prev.length === 0;
  const previous = new Map((site.products || []).map((p) => [p.name, p]));
  site.products = items.map((p) => {
    const old = previous.get(p.name);
    // Shopify/Woo JSON carries variants and stock; rebuilding from the old record threw them away and
    // then every product page had to be opened again — the throttling we are trying to avoid.
    const variants = (p.variants && p.variants.length) ? p.variants : (old && old.variants ? old.variants : null);
    return {
      name: p.name, price: p.price, weight: p.weight || null, url: p.url || null,
      stock: p.stock || (old && old.stock) || null,
      variants,
      variantsAt: (p.variants && p.variants.length) ? Date.now() : (old && old.variantsAt ? old.variantsAt : 0),
    };
  });
  // attach the shop's own facet labels (Top Shelf, AAAA+, …) before anything is stored
  for (const item of site.products || []) {
    const facets = deriveFacets(item.name, item.url);
    if (facets.length) item.facets = facets; else delete item.facets;
  }
  if (site.deep) {
    // A manual "sizes" refresh must not be ignored because the 6 h TTL still holds.
    if (opts.refreshVariants) {
      for (const p of site.products) { delete p.variantsAt; delete p.variantsFailedAt; delete p.variantsError; }
    }
    await enrichVariants(site.products, opts.perRun || 1, site.auth);
  }
  site.lastDiff = isEmptyChange(diff) ? null : diff;
  site.lastChange = !first && !isEmptyChange(diff) ? Date.now() : site.lastChange || 0;
  site.count = items.length;
  site.via = via;
  site.error = null;
  delete site.retryAt;
  site.lastChecked = Date.now();
  return { changed: !first && !isEmptyChange(diff), first, diff, via, count: items.length };
}

/** Human message for a change, or null when nothing worth sending. */
export function changeMessage(site, result) {
  if (!result || !result.changed) return null;
  const lines = [`🔔 ${site.name}`, `${site.url}`];
  const d = result.diff;
  // Every item links to its own page when the shop exposes a URL, so a "new" line is one tap
  // away from the product instead of a dead name.
  const name = (p) => (p.url ? `<a href="${String(p.url).replace(/"/g, '&quot;')}">${p.name}</a>` : p.name);
  if (d.added.length) { lines.push(`\n🆕 ${d.added.length} new`); d.added.slice(0, 8).forEach((p) => lines.push(`  + ${name(p)}${p.price ? ` — ${p.price}` : ''}`)); }
  if (d.removed.length) { lines.push(`\n❌ ${d.removed.length} gone`); d.removed.slice(0, 8).forEach((p) => lines.push(`  − ${name(p)}`)); }
  if (d.updated.length) { lines.push(`\n💸 ${d.updated.length} price change(s)`); d.updated.slice(0, 8).forEach((p) => lines.push(`  ${p.direction === 'down' ? '↓' : '↑'} ${name(p)}: ${p.oldPrice} → ${p.newPrice}`)); }
  return lines.join('\n');
}
