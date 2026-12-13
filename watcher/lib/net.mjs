// Shared engine file: identical in madame-haze (bot/lib) and SiteSentry (watcher/lib).
// Shared fetch for the shop layer: plain fetch, with an optional DNS-over-HTTPS retry.
// A VPN that filters DNS makes shop domains unresolvable, which looks exactly like a broken
// scraper ("fetch failed"). SITE_DOH=1 resolves through 1.1.1.1 and keeps TLS SNI correct.
import https from 'node:https';

const TIMEOUT_MS = Number(process.env.SITE_TIMEOUT_MS || process.env.SITESENTRY_TIMEOUT_MS || 20000);

// Some networks (a VPN with DNS filtering) make shop domains unresolvable, which shows up as
// "fetch failed" and looks like a broken scraper. SITE_DOH=1 resolves through DNS-over-HTTPS and
// hands the address to node:https while keeping TLS SNI on the real hostname. No new packages.

const dohCache = new Map();

export async function dohResolve(hostname) {
  const hit = dohCache.get(hostname);
  if (hit && hit.until > Date.now()) return hit.ip;
  const res = await fetch(`https://1.1.1.1/dns-query?name=${encodeURIComponent(hostname)}&type=A`,
    { headers: { accept: 'application/dns-json' }, signal: AbortSignal.timeout(4000) });
  const data = await res.json();
  const answer = (data.Answer || []).find((a) => a.type === 1 && /^\d+\.\d+\.\d+\.\d+$/.test(a.data));
  if (!answer) throw new Error(`DoH: no A record for ${hostname}`);
  dohCache.set(hostname, { ip: answer.data, until: Date.now() + 10 * 60000 });
  return answer.data;
}

// Minimal response shape, compatible with the parts of fetch() this file uses.
export function getVia(url, headers, timeoutMs) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = https.get({
      hostname: u.hostname,
      port: u.port || 443,
      path: `${u.pathname}${u.search}`,
      servername: u.hostname,
      // node calls this as (hostname, options, cb) or (hostname, cb); handle both
      lookup(hostname, options, callback) {
        const cb = typeof options === 'function' ? options : callback;
        const opts = (options && typeof options === 'object') ? options : {};
        dohResolve(hostname)
          .then((ip) => (opts.all ? cb(null, [{ address: ip, family: 4 }]) : cb(null, ip, 4)))
          .catch(cb);
      },
      headers: { ...headers, host: u.host },
      timeout: timeoutMs,
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        resolve(getVia(new URL(res.headers.location, url).href, headers, timeoutMs));
        return;
      }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; if (body.length > 8 * 1024 * 1024) req.destroy(new Error('response too large')); });
      res.on('end', () => {
        // node gives a plain headers object; fetch users expect getSetCookie(). Without this
        // shim the DoH path silently drops every cookie and logins cannot persist.
        const headers = res.headers;
        if (typeof headers.getSetCookie !== 'function') {
          headers.getSetCookie = () => {
            const raw = headers['set-cookie'];
            return Array.isArray(raw) ? raw : (raw ? [raw] : []);
          };
        }
        resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, headers, text: async () => body });
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

// Try the normal fetch first; only when it fails and SITE_DOH is on, retry through DoH. A shop
// that resolves normally never pays for the extra path.
export async function netFetch(url, init = {}) {
  try {
    return await fetch(url, init);
  } catch (err) {
    if (!process.env.SITE_DOH) throw err;
    return getVia(url, init.headers || {}, TIMEOUT_MS);
  }
}
