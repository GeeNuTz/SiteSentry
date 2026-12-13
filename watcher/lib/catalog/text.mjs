// Text helpers shared by every parser. No dependencies, no I/O.

/** 'PRÉ-ROLL (Δ-9 THC)' -> 'pre roll delta 9 thc'. Used for matching only, never shown. */
export function norm(s) {
  return loose(s).replace(/[^a-z0-9]+/g, ' ').trim();
}

/**
 * Like norm() but keeps '+' and '.', which grades and abbreviations need:
 * 'AAAA+' stays 'aaaa+', 'S.B. TONIC' stays 's.b. tonic'.
 */
export function loose(s) {
  return String(s || '')
    .replace(/[Δδ∆]/g, ' delta ')
    .replace(/ß/g, 'ss')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')           // accents
    .replace(/[\p{Extended_Pictographic}‍️•·]/gu, ' ')    // emoji, bullets
    .toLowerCase()
    .replace(/[^a-z0-9+.]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** URL path slug as words: '/collections/weed-thca' -> 'weed thca'. */
export function slugWords(url) {
  try {
    const p = new URL(url).pathname.replace(/\.html?$/i, '');
    return norm(p.split('/').filter(Boolean).pop() || '');
  } catch { return ''; }
}

/** Display label: strip emoji/bullets and decorative punctuation, keep accents. */
export function cleanLabel(s) {
  return String(s || '')
    .replace(/[\p{Extended_Pictographic}‍️•]/gu, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-–—:·|]+|[\s\-–—:·|]+$/g, '')
    .trim();
}

/** 'GÉLATO 41' -> 'Gélato 41'. Mixed-case input ('Ice Cream X Sherbanger') is left as the shop wrote it. */
export function titleCase(s) {
  const t = String(s || '').trim();
  const letters = t.replace(/[^\p{L}]/gu, '');
  if (!letters || letters !== letters.toUpperCase()) return t;
  return t.toLowerCase().replace(/(^|[\s\-/(×x])(\p{L})/gu, (m, a, b) => a + b.toUpperCase())
    .replace(/\b(Og|Cbd|Thc|Thca|Hhc|Usa|Uk|Bho|Dho|Xl|Xxl|Ks)\b/g, (w) => w.toUpperCase())
    .replace(/\bX\b/g, 'x');
}

export function slug(s, max = 40) {
  return norm(s).replace(/\s+/g, '-').slice(0, max).replace(/-+$/, '');
}

/** Compile once: a regex source from taxonomy.json is always case-insensitive. */
const cache = new Map();
export function rx(src) {
  if (!cache.has(src)) cache.set(src, new RegExp(src, 'i'));
  return cache.get(src);
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}
