// Site logins (WooCommerce / WordPress).
//
// Shared engine file: identical in miss-delta (bot/lib) and SiteSentry (watcher/lib).
// Credentials never live in the repo: they sit in .auth.json next to lib/ (chmod 600, gitignored),
// or at SITES_AUTH_FILE, keyed by profile name. A site points at a profile via `auth: "<name>"`.
//
//   { "gbox": { "username": "…", "password": "…", "loginUrl": "https://gbox.example/mein-konto/" } }

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { netFetch } from './net.mjs';

// fileURLToPath: URL.pathname breaks on Windows ('/C:/…', '%20' for spaces)
const AUTH_FILE = process.env.SITES_AUTH_FILE || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.auth.json');
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

const jars = new Map();   // `${profile}@${host}` -> { jar, at }  (two logins on one host no longer share cookies)

function profiles() {
  try { return JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8')); } catch { return {}; }
}

export function authProfile(name) {
  const p = profiles()[name];
  return p && p.username && p.password ? p : null;
}

function cookieHeader(jar) {
  return Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
}

function absorb(jar, res) {
  const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  for (const c of raw) {
    const [pair] = c.split(';');
    const idx = pair.indexOf('=');
    if (idx > 0) jar[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
  }
}

function looksLoggedOut(html) {
  return /woocommerce-form-login|gg_approval_required|name="woocommerce-login-nonce"/i.test(html || '');
}

/**
 * A page that is a login wall rather than a shop: WooCommerce's login form, a site-password gate
 * (gbox.example), or any page whose main form asks for a password and lists no products.
 */
export function isLoginPage(html) {
  const h = String(html || '');
  if (looksLoggedOut(h)) return true;
  const password = /<input[^>]+type=["']?password/i.test(h);
  const products = (h.match(/(?:\/product\/|\/produkt\/|\/produit\/|woocommerce-loop-product|product-card|"@type"\s*:\s*"Product")/gi) || []).length;
  return password && products < 2;
}

/** The saved login whose login page is on this shop (gbox.example → "gbox"), or null. */
export function profileForUrl(url) {
  let host = '';
  try { host = new URL(url).host.replace(/^www\./, ''); } catch { return null; }
  for (const [name, p] of Object.entries(profiles())) {
    if (!p || !p.username || !p.password || name.startsWith('_')) continue;
    try { if (new URL(p.loginUrl || '').host.replace(/^www\./, '') === host) return name; } catch { /* no login url */ }
  }
  return null;
}

async function fetchWith(jar, url) {
  const headers = { 'user-agent': UA, accept: 'text/html,application/xhtml+xml' };
  if (Object.keys(jar).length) headers.cookie = cookieHeader(jar);
  const res = await netFetch(url, { redirect: 'manual', headers, signal: AbortSignal.timeout(30000) });
  absorb(jar, res);
  return res;
}


// Many themes replace the WooCommerce account form, so its nonce flow fails even with valid
// credentials. wp-login.php is the one path every WordPress shop keeps: seed the test cookie,
// POST, and treat the wordpress_logged_in cookie as proof.
async function wpLoginFallback(jar, loginUrl, p) {
  const origin = new URL(loginUrl).origin;
  const url = `${origin}/wp-login.php`;
  await fetchWith(jar, url).catch(() => {});
  const body = new URLSearchParams({
    log: p.username,
    pwd: p.password,
    'wp-submit': 'Log In',
    redirect_to: loginUrl,
    testcookie: '1',
  });
  const res = await netFetch(url, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      'user-agent': UA,
      'content-type': 'application/x-www-form-urlencoded',
      cookie: cookieHeader(jar),
      referer: url,
    },
    body: body.toString(),
    signal: AbortSignal.timeout(30000),
  });
  absorb(jar, res);
  return Object.keys(jar).some((k) => k.startsWith('wordpress_logged_in'));
}

/** Log in once per host, keep the cookies, reuse them. */
export async function login(name) {
  const p = authProfile(name);
  if (!p) throw new Error(`no saved login "${name}" — add it in the dashboard: Settings → Site logins`);
  if (!/^https?:\/\//i.test(p.loginUrl || '')) throw new Error(`saved login "${name}" has no login page — set it in Settings → Site logins`);
  const loginUrl = p.loginUrl;
  const jar = {};
  const page = await fetchWith(jar, loginUrl);
  const html = await page.text();

  const nonce = (html.match(/name="woocommerce-login-nonce"\s+value="([^"]+)"/i) || [])[1]
             || (html.match(/name="woocommerce-login-nonce"[^>]*value="([^"]+)"/i) || [])[1];
  if (!nonce) throw new Error('login form not found (no woocommerce-login-nonce)');

  const body = new URLSearchParams({
    username: p.username,
    password: p.password,
    rememberme: 'forever',
    'woocommerce-login-nonce': nonce,
    _wp_http_referer: new URL(loginUrl).pathname,
    login: 'Login',
  });

  await fetchWith(jar, loginUrl); // refresh cookies before POST
  const post = await netFetch(loginUrl, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      'user-agent': UA,
      'content-type': 'application/x-www-form-urlencoded',
      cookie: cookieHeader(jar),
      referer: loginUrl,
    },
    body: body.toString(),
    signal: AbortSignal.timeout(30000),
  });
  absorb(jar, post);

  const after = await fetchWith(jar, loginUrl);
  const check = await after.text();
  if (looksLoggedOut(check)) {
    const ok = await wpLoginFallback(jar, loginUrl, p).catch(() => false);
    if (!ok) throw new Error('login rejected (both the shop form and wp-login.php)');
  }

  const entry = { jar, at: Date.now() };
  jars.set(`${name}@${new URL(loginUrl).host}`, entry);
  return entry;
}

/** Fetch a page as a logged-in user; log in again once if the session expired. */
export async function fetchAuthed(url, name) {
  const key = `${name}@${new URL(url).host}`;
  let entry = jars.get(key);
  if (!entry || Date.now() - entry.at > 6 * 3600e3) entry = await login(name);

  // Follow redirects by hand (redirect: 'manual' keeps Set-Cookie): a trailing-slash 301 used to
  // come back as an empty page. A redirect to the login page means the session is gone.
  const get = async (jar) => {
    let target = url;
    for (let hop = 0; hop < 5; hop += 1) {
      const res = await fetchWith(jar, target);
      const loc = res.status >= 300 && res.status < 400 && (typeof res.headers.get === 'function' ? res.headers.get('location') : res.headers.location);
      if (!loc) return { res, html: await res.text(), loggedOut: false };
      if (/mein-konto|my-account|mon-compte|login|wp-login/i.test(loc)) return { res, html: '', loggedOut: true };
      target = new URL(loc, target).href;
    }
    throw new Error('too many redirects');
  };

  // One request on the happy path. (Before: a clone().text() that the DNS-over-HTTPS response
  // does not support, then always a second identical request.)
  let out = await get(entry.jar);
  if (out.loggedOut || looksLoggedOut(out.html)) {
    entry = await login(name);
    out = await get(entry.jar);
    if (out.loggedOut || looksLoggedOut(out.html)) throw new Error('still logged out after a fresh login');
  }
  return { res: out.res, html: out.html };
}
