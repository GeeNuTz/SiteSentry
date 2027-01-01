// SiteSentry runtime: where data lives, one way to check a site, the watch loop, Telegram alerts.
//
// lib/ is the engine shared byte-for-byte with the Miss Delta bot. Everything here is what the bot
// does in index.js (scheduler, alert outbox, locks), without the bot.
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync, writeFileSync, mkdirSync, renameSync, existsSync } from 'node:fs';

const HERE = dirname(fileURLToPath(import.meta.url));

// SITESENTRY_DATA moves sites.json, backoff.json, outbox.json and .auth.json together, which is
// what the desktop app needs (its install folder is read-only). Set before the engine is imported.
export const DATA = process.env.SITESENTRY_DATA || join(HERE, 'data');
process.env.SITES_DATA_DIR = process.env.SITES_DATA_DIR || DATA;
process.env.SITES_AUTH_FILE = process.env.SITES_AUTH_FILE
  || (process.env.SITESENTRY_DATA ? join(DATA, '.auth.json') : join(HERE, '.auth.json'));
export const FILE = join(DATA, 'sites.json');
const OUTBOX = join(DATA, 'outbox.json');

export const Sites = await import('./lib/sites.mjs');

// ---------------------------------------------------------------- Telegram
// Optional. SiteSentry works without Telegram: changes show in the dashboard either way.
// The bot token and chat come from the environment, or from Settings in the dashboard
// (DATA/config.json, mode 600). The environment wins.
const CONFIG = join(DATA, 'config.json');
const readConfig = () => { try { return JSON.parse(readFileSync(CONFIG, 'utf8')) || {}; } catch { return {}; } };
export function telegramSettings() {
  const c = readConfig();
  const envToken = process.env.SITESENTRY_BOT_TOKEN || process.env.BOT_TOKEN || '';
  const envChat = process.env.SITESENTRY_CHAT_ID || process.env.CHAT_ID || '';
  return {
    token: envToken || c.botToken || '', chat: envChat || c.chatId || '',
    tokenFromEnv: !!envToken, chatFromEnv: !!envChat,
  };
}
export function saveTelegramSettings(patch) {
  const c = { ...readConfig(), ...patch };
  mkdirSync(DATA, { recursive: true });
  writeFileSync(`${CONFIG}.tmp`, JSON.stringify(c, null, 2) + '\n', { mode: 0o600 });
  renameSync(`${CONFIG}.tmp`, CONFIG);
  return telegramSettings();
}
const TOKEN_ = () => telegramSettings().token;
const CHAT_ = () => telegramSettings().chat;
export const notifyConfigured = () => Boolean(TOKEN_() && CHAT_());

/** One Telegram message (HTML). Returns true when Telegram accepted it. */
export async function sendTelegram(text, chatId = CHAT_()) {
  const TOKEN = TOKEN_();
  if (!TOKEN || !chatId) return false;
  try {
    const res = await fetch(`https://api.telegram.org/bot${TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true }),
      signal: AbortSignal.timeout(15000),
    });
    const body = await res.json().catch(() => ({}));
    if (!body.ok) console.error(`telegram: ${body.description || res.status}`);
    return !!body.ok;
  } catch (e) { console.error(`telegram: ${e.message}`); return false; }
}

const readOutbox = () => { try { return JSON.parse(readFileSync(OUTBOX, 'utf8')); } catch { return []; } };
const writeOutbox = (list) => {
  mkdirSync(DATA, { recursive: true });
  writeFileSync(`${OUTBOX}.tmp`, JSON.stringify(list, null, 2), { mode: 0o600 });
  renameSync(`${OUTBOX}.tmp`, OUTBOX);
};

/** Send, or queue and retry later: an alert is never lost to a network blip. */
export async function deliver(text, chatId) {
  if (!notifyConfigured()) return null;              // alerts not set up: the dashboard still shows changes
  if (await sendTelegram(text, chatId || CHAT_())) return true;
  const list = readOutbox();
  list.push({ text, chatId: chatId || null, at: Date.now(), tries: 0 });
  writeOutbox(list.slice(-100));
  return false;
}

export async function flushOutbox() {
  if (!notifyConfigured() || !existsSync(OUTBOX)) return;
  const keep = [];
  for (const a of readOutbox()) {
    if (await sendTelegram(a.text, a.chatId || CHAT_())) continue;
    a.tries = (a.tries || 0) + 1;
    if (a.tries < 12 && Date.now() - a.at < 48 * 3600e3) keep.push(a);
  }
  writeOutbox(keep);
}

// ---------------------------------------------------------------- one way to check a site
const locks = new Set();

/**
 * Check one site, store the result without undoing edits made meanwhile, alert on change.
 * Used by the CLI, the dashboard's button and the watch loop alike.
 */
export async function runSiteCheck(id, opts = {}) {
  if (locks.has(id)) return { busy: true };
  locks.add(id);
  try {
    const data = Sites.loadSites(FILE);
    const site = data.sites.find((x) => x.id === id);
    if (!site) return { missing: true };
    // a paused shop is never contacted, whatever asked for the check (same rule as the bot, 1.39)
    if (site.enabled === false) return { site, paused: true, result: { error: 'paused', paused: true, changed: false, count: site.count || 0 } };
    let result;
    try {
      result = await Sites.checkSite(site, { allSites: data.sites, ...opts });
      if (!result.error) site.rateStrikes = 0;
    } catch (err) {
      site.error = String((err && err.message) || err);
      site.lastChecked = Date.now();
      const cooling = /cooling down|rate limited/i.test(site.error);
      site.retryAt = Date.now() + (cooling ? 5 : 10) * 60000;
      if (cooling) {
        site.rateStrikes = (site.rateStrikes || 0) + 1;
        if (site.rateStrikes >= 2 && site.deep !== false) {
          site.deep = false;
          site.intervalMinutes = Math.max(600, site.intervalMinutes || 300);
          site.error += ` — sizes off and interval raised to ${site.intervalMinutes} min after repeated rate limits`;
        }
      } else site.rateStrikes = 0;
      result = { error: site.error, changed: false, count: site.count || 0 };
    }
    const stored = Sites.storeCheckedSite(FILE, site);
    if (!stored) return { deleted: true };
    let alerted = null;
    if (result.changed) {
      const msg = Sites.changeMessage(stored, result);
      if (msg) alerted = await deliver(msg, stored.chatId);
    }
    return { site: stored, result, alerted };
  } finally { locks.delete(id); }
}

// ---------------------------------------------------------------- the watch loop
let sweeping = false;

/** Check every due site once, one at a time. Returns how many were checked. */
export async function sweep(log = console.log) {
  if (sweeping) return 0;
  sweeping = true;
  let n = 0;
  try {
    await flushOutbox();
    const due = Sites.dueSites(Sites.loadSites(FILE)).map((x) => x.id);
    for (const id of due) {
      const r = await runSiteCheck(id);
      if (!r.site) continue;
      n += 1;
      const { result } = r;
      log(`${id}: ${result.error ? `error ${result.error}` : `${result.count} items via ${result.via}${result.changed ? ' · CHANGED' : ''}${result.held ? ' · held' : ''}`}`);
    }
  } catch (e) {
    log(`sweep failed: ${e.message}`);
  } finally { sweeping = false; }
  return n;
}

/** Every 30 s, check what is due. Spread the first round so a restart is not a burst. */
export function startWatching(log = console.log) {
  try {
    const data = Sites.loadSites(FILE);
    let spread = 0;
    for (const s of data.sites) {
      if (s.enabled === false) continue;
      const due = (s.lastChecked || 0) + Math.max(1, s.intervalMinutes || 300) * 60000 <= Date.now();
      if (due && !(s.retryAt > Date.now())) { s.retryAt = Date.now() + 10000 + Math.floor(Math.random() * 290000); spread += 1; }
    }
    if (spread) { Sites.saveSites(FILE, data); log(`startup: ${spread} due check(s) spread over 5 min`); }
  } catch (e) { log(`sites: ${e.message}`); }
  const timer = setInterval(() => { sweep(log); }, 30000);
  return () => clearInterval(timer);
}
