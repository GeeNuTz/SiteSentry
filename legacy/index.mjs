#!/usr/bin/env node
/**
 * SiteSentry watcher — headless monitor.
 *
 *   node index.mjs check            one pass over every enabled monitor
 *   node index.mjs check --id X     one monitor
 *   node index.mjs watch            loop, honouring each monitor's intervalMinutes
 *   node index.mjs add <url> [name] [minutes]
 *   node index.mjs list
 *   node index.mjs test-notify      send a test message to the configured chat
 *
 * Fetching is direct: no public CORS proxy, so the URL list never leaves this machine except
 * as the request itself. State lives in state.json; the browser app is the config UI, not the engine.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractProducts } from './extract.mjs';
import { diffProducts, isEmptyChange, summarise } from './diff.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = process.env.SITESENTRY_CONFIG || join(HERE, 'monitors.json');
const STATE_PATH = process.env.SITESENTRY_STATE || join(HERE, 'state.json');
const TIMEOUT_MS = Number(process.env.SITESENTRY_TIMEOUT_MS || 20000);
const UA = process.env.SITESENTRY_UA || 'SiteSentry/1.0 (+local watcher)';

const readJson = (p, fallback) => {
  try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return fallback; }
};
const writeJson = (p, data) => {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
};
const now = () => Date.now();

// ------------------------------------------------------------------ fetch
async function fetchPage(url) {
  const res = await fetch(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
  const type = res.headers.get('content-type') || '';
  if (!/html|xml|text/i.test(type)) throw new Error(`not HTML (${type})`);
  return res.text();
}

// ------------------------------------------------------------------ notifications
async function notify(text) {
  const token = process.env.SITESENTRY_BOT_TOKEN || process.env.BOT_TOKEN;
  const chat = process.env.SITESENTRY_CHAT_ID || process.env.CHAT_ID;
  if (!token || !chat) return { sent: false, reason: 'no token/chat configured' };
  const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true }),
  });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) return { sent: false, reason: j.description || `HTTP ${r.status}` };
  return { sent: true };
}

// ------------------------------------------------------------------ core
async function checkMonitor(monitor, state) {
  const started = now();
  const before = state.monitors[monitor.id]?.products || [];
  const html = await fetchPage(monitor.url);
  const { items, via } = extractProducts(html);
  if (!items.length) throw new Error(`no products found (strategy: ${via})`);

  const d = diffProducts(before, items);
  const first = before.length === 0;
  state.monitors[monitor.id] = {
    products: items.map((p) => ({ name: p.name, price: p.price })),
    lastChecked: started,
    via,
    count: items.length,
  };
  writeJson(STATE_PATH, state);

  const result = { monitor, via, count: items.length, changes: d, first, ms: now() - started };
  if (!first && !isEmptyChange(d)) {
    result.notified = await notify(summarise(monitor, d));
  }
  return result;
}

function logLine(r) {
  const tag = r.first ? 'baseline' : isEmptyChange(r.changes) ? 'no change' : 'CHANGED';
  const bits = [`${r.monitor.name || r.monitor.id}`, tag, `${r.count} items`, `via ${r.via}`, `${r.ms}ms`];
  if (r.notified) bits.push(r.notified.sent ? 'notified' : `notify failed: ${r.notified.reason}`);
  console.log(bits.join(' · '));
}

async function runAll({ onlyId } = {}) {
  const cfg = readJson(CONFIG_PATH, { monitors: [] });
  const state = readJson(STATE_PATH, { monitors: {} });
  const targets = (cfg.monitors || []).filter((m) => m.enabled !== false && (!onlyId || m.id === onlyId));
  if (!targets.length) { console.log('no monitors to check'); return; }
  for (const m of targets) {
    try {
      logLine(await checkMonitor(m, state));
    } catch (err) {
      state.monitors[m.id] = { ...(state.monitors[m.id] || {}), error: String(err.message || err), lastChecked: now() };
      writeJson(STATE_PATH, state);
      console.log(`${m.name || m.id} · ERROR · ${err.message || err}`);
    }
  }
}

async function watchLoop() {
  console.log('watching — Ctrl-C to stop');
  const due = new Map();
  for (;;) {
    const cfg = readJson(CONFIG_PATH, { monitors: [] });
    const list = (cfg.monitors || []).filter((m) => m.enabled !== false);
    const t = now();
    const batch = list.filter((m) => (due.get(m.id) || 0) <= t);
    for (const m of batch) due.set(m.id, t + Math.max(1, m.intervalMinutes || 15) * 60_000);
    if (batch.length) await runAll({});
    await new Promise((r) => setTimeout(r, 5000));
  }
}

// ------------------------------------------------------------------ CLI
const [, , cmd = 'check', ...rest] = process.argv;
const idFlag = rest.indexOf('--id');

function addMonitor(url, name, minutes) {
  if (!/^https?:\/\//.test(url || '')) { console.error('usage: add <http(s) url> [name] [minutes]'); process.exit(2); }
  const cfg = readJson(CONFIG_PATH, { monitors: [] });
  const id = (name || url).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || `m${cfg.monitors.length + 1}`;
  if (cfg.monitors.some((m) => m.id === id)) { console.error(`monitor id already exists: ${id}`); process.exit(2); }
  cfg.monitors.push({ id, url, name: name || url, intervalMinutes: Number(minutes) || 30, enabled: true });
  writeJson(CONFIG_PATH, cfg);
  console.log(`added ${id} → ${url} every ${Number(minutes) || 30} min`);
}

switch (cmd) {
  case 'check':
    await runAll({ onlyId: idFlag !== -1 ? rest[idFlag + 1] : undefined });
    break;
  case 'watch':
    await watchLoop();
    break;
  case 'add':
    addMonitor(rest[0], rest[1], rest[2]);
    break;
  case 'list': {
    const cfg = readJson(CONFIG_PATH, { monitors: [] });
    const state = readJson(STATE_PATH, { monitors: {} });
    for (const m of cfg.monitors) {
      const s = state.monitors[m.id] || {};
      console.log(`${m.id}\t${m.intervalMinutes}m\t${s.count ?? '-'} items\t${s.error ? 'ERROR: ' + s.error : s.lastChecked ? new Date(s.lastChecked).toISOString() : 'never checked'}\t${m.url}`);
    }
    if (!cfg.monitors.length) console.log('no monitors');
    break;
  }
  case 'test-notify': {
    const r = await notify('SiteSentry test — delivery works.');
    console.log(r.sent ? 'sent' : `failed: ${r.reason}`);
    process.exit(r.sent ? 0 : 1);
  }
  default:
    console.log('commands: check | watch | add <url> [name] [minutes] | list | test-notify');
    process.exit(2);
}
