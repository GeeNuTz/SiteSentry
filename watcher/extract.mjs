/**
 * Deterministic product extraction.
 *
 * Order matters: structured data first (JSON-LD), then OpenGraph/product meta, then a
 * conservative anchor heuristic. Gemini is NOT used here — an LLM per page per interval is
 * expensive and non-deterministic, and a monitor that answers differently on every run is
 * worse than no monitor.
 */

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', euro: '€', pound: '£' };

export function decodeEntities(s) {
  return String(s).replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, code) => {
    if (code[0] === '#') {
      const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[code.toLowerCase()] ?? m;
  });
}

export function stripTags(s) {
  return decodeEntities(String(s).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

export function normaliseName(name) {
  return stripTags(name)
    .toLowerCase()
    .replace(/[®™©]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** "1.299,00 €" / "$1,299.00" / "12.5" -> { amount, currency, text } */
export function parsePrice(raw, currencyHint) {
  if (raw == null) return null;
  let text = String(raw).trim();
  let currency = currencyHint || null;
  const symbol = text.match(/[$€£¥₽₹]/);
  if (symbol && !currency) currency = { $: 'USD', '€': 'EUR', '£': 'GBP', '¥': 'JPY', '₽': 'RUB', '₹': 'INR' }[symbol[0]];
  if (!currency) {
    const iso = text.match(/\b([A-Z]{3})\b/);
    if (iso) currency = iso[1];
  }
  const num = text.replace(/[^\d.,]/g, '');
  if (!num) return null;
  // Decide the decimal separator: the last punctuation followed by 1-2 digits is decimal.
  const lastComma = num.lastIndexOf(',');
  const lastDot = num.lastIndexOf('.');
  let amount;
  if (lastComma > lastDot) amount = Number(num.replace(/\./g, '').replace(',', '.'));
  else amount = Number(num.replace(/,/g, ''));
  if (!Number.isFinite(amount)) return null;
  return { amount, currency: currency || null, text: text.replace(/\s+/g, ' ').trim() };
}

function jsonLdBlocks(html) {
  const out = [];
  const re = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) out.push(m[1]);
  return out;
}

function flattenLd(node, acc) {
  if (!node) return acc;
  if (Array.isArray(node)) { for (const n of node) flattenLd(n, acc); return acc; }
  if (typeof node !== 'object') return acc;
  const type = [].concat(node['@type'] || []).map((t) => String(t).toLowerCase());
  if (type.includes('product')) acc.products.push(node);
  if (type.includes('itemlist') && Array.isArray(node.itemListElement)) {
    for (const el of node.itemListElement) flattenLd(el.item || el, acc);
  }
  if (type.includes('offer') || node.price != null) acc.offers.push(node);
  for (const k of ['@graph', 'mainEntity', 'hasVariant']) if (node[k]) flattenLd(node[k], acc);
  return acc;
}

function offersOf(product) {
  const offers = [].concat(product.offers || []).flat();
  const out = [];
  for (const o of offers) {
    if (!o) continue;
    const spec = [].concat(o.priceSpecification || []);
    const candidates = [o, ...spec];
    for (const c of candidates) {
      const price = c.price ?? c.lowPrice ?? c.highPrice;
      if (price != null) out.push({ price, currency: c.priceCurrency || o.priceCurrency || null });
    }
  }
  return out;
}

function fromJsonLd(html) {
  const acc = { products: [], offers: [] };
  let parsed = 0;
  for (const block of jsonLdBlocks(html)) {
    try { flattenLd(JSON.parse(block), acc); parsed++; } catch { /* one bad block must not kill the page */ }
  }
  if (!parsed) return [];
  const seen = new Set();
  const items = [];
  for (const p of acc.products) {
    const name = p.name || p.headline;
    if (!name) continue;
    const key = normaliseName(name);
    if (seen.has(key)) continue;
    seen.add(key);
    const offer = offersOf(p)[0];
    items.push({
      name: stripTags(name),
      price: offer ? parsePrice(offer.price, offer.currency)?.text ?? null : null,
      source: 'json-ld',
    });
  }
  return items;
}

function metaContent(html, prop) {
  const re = new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]*content=["']([^"']*)["']`, 'i');
  const alt = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${prop}["']`, 'i');
  return (html.match(re) || html.match(alt) || [])[1] || null;
}

function fromMeta(html) {
  const title = metaContent(html, 'og:title') || (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1];
  const price = metaContent(html, 'product:price:amount') || metaContent(html, 'og:price:amount');
  const currency = metaContent(html, 'product:price:currency') || metaContent(html, 'og:price:currency');
  if (!title || !price) return [];
  return [{ name: stripTags(title), price: parsePrice(price, currency)?.text ?? null, source: 'meta' }];
}

const PRICE_RE = /(?:[$€£¥₽₹]\s?\d[\d.,]*|\d[\d.,]*\s?(?:[$€£¥₽₹]|EUR|USD|GBP|CHF|PLN))/;

function fromAnchors(html) {
  const out = [];
  const re = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]{4,240}?)<\/a>/gi;
  let m;
  while ((m = re.exec(html))) {
    const text = stripTags(m[2]);
    if (text.length < 4 || text.length > 160) continue;
    const pm = text.match(PRICE_RE);
    if (!pm) continue;
    const name = text.replace(pm[0], '').replace(/[-–—|,]\s*$/, '').trim();
    if (name.length < 3) continue;
    out.push({ name, price: parsePrice(pm[0])?.text ?? null, source: 'anchor' });
  }
  // collapse duplicates, keep first occurrence order
  const seen = new Set();
  return out.filter((p) => {
    const key = normaliseName(p.name);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * @returns {{items: Array<{name, price, source}>, via: string}} — `via` says which strategy won,
 * so a monitor that starts returning heuristic noise is visible instead of silent.
 */
export function extractProducts(html) {
  if (!html || typeof html !== 'string') return { items: [], via: 'empty' };
  const ld = fromJsonLd(html);
  if (ld.length) return { items: ld, via: 'json-ld' };
  const meta = fromMeta(html);
  if (meta.length) return { items: meta, via: 'meta' };
  const anchors = fromAnchors(html);
  if (anchors.length) return { items: anchors, via: 'anchor' };
  return { items: [], via: 'none' };
}
