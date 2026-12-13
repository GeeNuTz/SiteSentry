// Site logins (WooCommerce / WordPress).
//
// Credentials never live in the repo: they sit in bot/.auth.json (chmod 600, gitignored)
// keyed by profile name, and a site points at a profile via `auth: "<name>"`.
//
//   { "ggas": { "username": "…", "password": "…", "loginUrl": "https://ggas.shop/mein-konto/" } }

import fs from 'node:fs';
import { netFetch } from './net.mjs';
import path from 'node:path';

// `import.meta.url` pathname is '/C:/Users/Gee%20N/…' on Windows: fileURLToPath decodes it properly.
import { fileURLToPath } from 'node:url';
const AUTH_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.auth.json');
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

const jars = new Map();   // host -> { cookie, at }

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
    redirect_to: `${origin}/mein-konto/`,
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
  if (!p) throw new Error(`no auth profile "${name}" — create bot/.auth.json`);

  const loginUrl = p.loginUrl || (new URL(p.username && 'https://example.invalid').origin);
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

  const res = await fetchWith(jar, loginUrl); // refresh cookies before POST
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

  const host = new URL(loginUrl).host;
  jars.set(host, { jar, at: Date.now() });
  return jars.get(host);
}

/** Fetch a page as a logged-in user; re-login if the session expired. */
export async function fetchAuthed(url, name) {
  const host = new URL(url).host;
  let entry = jars.get(host);
  if (!entry || Date.now() - entry.at > 6 * 3600e3) entry = await login(name);

  let res = await fetchWith(entry.jar, url);
  if (res.status === 302) {
    const loc = res.headers.get('location') || '';
    if (/mein-konto|login/i.test(loc)) entry = await login(name);
  } else if (res.status === 200) {
    const html = await res.clone().text();
    if (looksLoggedOut(html)) entry = await login(name);
  }

  const final = await fetchWith(entry.jar, url);
  return { res: final, html: await final.text() };
}
