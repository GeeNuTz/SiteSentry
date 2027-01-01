// Shared engine file: identical in miss-delta (bot/lib) and SiteSentry (watcher/lib).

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


const UI_NOISE = /\b(choisir|ajouter|add to cart|add to basket|acheter|buy now|buy|panier|cart|dès|des|from|ab|option|options|select|en stock|out of stock|sold out|rupture|nouveau|new|promo|top shelf|best seller)\b/gi;

/** Strip shop chrome from a product name: "dès · 3,5 g Choisir" is not a name. */
export function cleanName(raw) {
  return stripTags(raw)
    .replace(UI_NOISE, ' ')
    .replace(/\bdès\b/gi, ' ')
    .replace(/[·•|]+/g, ' ')
    .replace(/\b\d+([.,]\d+)?\s*(g|gr|kg|ml|cl|l)\b/gi, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .replace(/^[-–—,;:]+|[-–—,;:]+$/g, '')
    .trim();
}

/** Product cards: <figure class="...product..."><figcaption> name + price </figcaption></figure> */
function fromCards(html) {
  const out = [];
  const figRe = /<figcaption[^>]*>([\s\S]*?)<\/figcaption>/gi;
  let m;
  while ((m = figRe.exec(html))) {
    const block = m[1];
    const priceMatch = block.match(/(?:[$€£¥₽₹]\s?\d[\d.,]*|\d[\d.,]*\s?(?:[$€£¥₽₹]|EUR|USD|GBP))/);
    if (!priceMatch) continue;
    // name: explicit product-name / title class, else the first anchor that is not the buy button
    const nameMatch = block.match(/<[^>]*class="[^"]*(?:product[-_]?name|product[-_]?title|item[-_]?name)[^"]*"[^>]*>([\s\S]*?)<\//i);
    let name = nameMatch ? stripTags(nameMatch[1]) : '';
    if (!name) {
      const anchors = [...block.matchAll(/<a\b[^>]*class="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi)]
        .filter(([, cls]) => !/buy|cart|cta|button|go|price/i.test(cls));
      if (anchors.length) name = stripTags(anchors[0][2]);
    }
    name = cleanName(name);
    if (!name || name.length < 3) continue;
    const weight = (stripTags(block).match(/\b\d+([.,]\d+)?\s*(?:g|gr)\b/i) || [])[0] || null;
    const hrefMatch = block.match(/<a[^>]+href="([^"]+)"/i);
    out.push({ name, price: parsePrice(priceMatch[0])?.text ?? null, weight, url: hrefMatch ? hrefMatch[1] : null, source: 'card' });
  }
  const seen = new Set();
  return out.filter((p) => { const k = normaliseName(p.name); if (seen.has(k)) return false; seen.add(k); return true; });
}

/** Variants: <option value="1">3.5 G ( 55,55 € )</option> on product pages. */

/**
 * Some themes ship the variant list as JSON inside the page:
 *   "variants":[{"id":…,"title":"1GR (5.50€/GR)","price":…}, …]
 * Titles like "3GR (5.50€/GR)" carry the size and the per-gram rate; strip the rate for the label.
 */
function fromEmbeddedVariants(html) {
  // Find "variants":[ … ] with real bracket counting (the array contains nested arrays),
  // then read each variant title like "5GR 5.00€/GR" as grams × per-gram rate.
  const key = html.search(/"variants"\s*:\s*\[/);
  if (key === -1) return [];
  let i = html.indexOf('[', key);
  let depth = 0, inStr = false, esc = false, endIdx = -1;
  for (let k = i; k < html.length; k++) {
    const ch = html[k];
    if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') { inStr = true; continue; }
    if (ch === '[') depth++;
    else if (ch === ']') { depth--; if (depth === 0) { endIdx = k; break; } }
  }
  if (endIdx === -1) return [];

  let arr;
  try { arr = JSON.parse(html.slice(i, endIdx + 1)); } catch { return []; }
  if (!Array.isArray(arr)) return [];

  const out = [];
  const seen = new Set();
  for (const v of arr) {
    const title = String(v.title || v.option1 || '').trim();
    // shops label the same thing "5G", "5GR" or "5 g" — accept all three
    const sizes = title.match(/([0-9]+(?:[.,][0-9]+)?)\s*(?:m?g|gr)\b/i);
    const rate = title.match(/([0-9]+(?:[.,][0-9]+)?)\s*€\s*\/\s*(?:m?g|gr)\b/i);
    if (!sizes) continue;
    const grams = Number(sizes[1].replace(',', '.'));
    let total = null;
    if (rate) total = grams * Number(rate[1].replace(',', '.'));
    else if (typeof v.price === 'number') total = v.price > 1000 ? v.price / 100 : v.price;
    else if (v.price && typeof v.price.amount === 'number') total = v.price.amount;
    if (total === null) continue;

    const label = `${Number.isInteger(grams) ? grams : grams.toFixed(1)} g`;
    if (seen.has(label)) continue;
    seen.add(label);
    // Only what the shop states: available false → sold out, true → in stock, missing → unknown.
    const soldOut = v.available === false ? true : (v.available === true ? false : undefined);
    out.push({
      name: label,
      label,
      price: `${total.toFixed(2).replace('.', ',')} €`,
      weight: label,
      soldOut,
      source: 'variant-json',
    });
  }
  return out.sort((a, b) => parseFloat(a.name) - parseFloat(b.name));
}

// Product-level stock. A shop can list every size and still have none of them: the page then
// says "En rupture de stock" / "Épuisé" / "Sold out" and the buy button is dead. That is a
// different fact from the ladder, and the ladder alone makes a sold-out item look buyable.
const OUT_PHRASES = [
  /en\s+rupture\s+de\s+stock/i, /rupture\s+de\s+stock/i, /épuisé/i, /epuise/i,
  /sold\s*out/i, /out\s*of\s*stock/i, /indisponible/i, /nicht\s+auf\s+lager/i,
];
const IN_PHRASES = [/en\s+stock/i, /du\s+stock\s+est\s+disponible/i, /in\s*stock/i, /auf\s+lager/i];

export function detectStock(html) {
  const text = stripTags(String(html || '')).slice(0, 200000);
  const out = OUT_PHRASES.some((re) => re.test(text));
  const inn = IN_PHRASES.some((re) => re.test(text));
  if (out && !inn) return 'out';
  if (inn && !out) return 'in';
  return null;
}

// WooCommerce stores the whole variation matrix in a data attribute on the form:
// data-product_variations="[{...}]". That is the authoritative ladder (label + price + stock),
// and it is what the "How much" dropdown is built from client-side.
// Some WooCommerce themes ship a bundle widget instead of `data-product_variations`: a JSON map
// {"14674":{"label":"14g (1/2oz)","price":174.9,"regular":199.9,"attrs":{...}}}. The payload is
// HTML-escaped, so look for the escaped form first and the plain one second.
function fromWooBundleJson(html) {
  const out = [];
  const seen = new Set();
  const patterns = [
    /&quot;label&quot;:&quot;([^&]+?)&quot;,&quot;price&quot;:([0-9.]+)/g,
    /"label"\s*:\s*"([^"]+)"\s*,\s*"price"\s*:\s*([0-9.]+)/g,
  ];
  for (const re of patterns) {
    let m;
    while ((m = re.exec(html))) {
      const label = decodeEntities(m[1]).replace(/\\\//g, '/').trim();
      const price = Number(m[2]);
      if (!label || !Number.isFinite(price) || price <= 0) continue;
      const key = label.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        name: label,
        label,
        price: `${price.toFixed(2).replace('.', ',')} €`,
        // the bundle JSON carries no stock: leave it unknown instead of claiming "in stock"
        source: 'woo-bundle-json',
      });
    }
    if (out.length) break;
  }
  return out;
}

function fromWooVariations(html) {
  const attr = html.match(/data-product_variations\s*=\s*"([\s\S]*?)"/i);
  if (!attr) return [];
  let json = attr[1];
  try { json = decodeEntities(json); } catch {}
  json = json.replace(/&quot;/g, '"').replace(/&#039;/g, "'").replace(/&amp;/g, '&');
  let arr;
  try { arr = JSON.parse(json); } catch { return []; }
  if (!Array.isArray(arr)) return [];
  const pretty = (() => {
    const map = new Map();
    const sel = html.match(/<select[^>]*name="attribute_pa_poids"[^>]*>([\s\S]*?)<\/select>/i);
    if (sel) {
      const re = /<option[^>]*value="([^"]+)"[^>]*>([^<]+)</gi;
      let m;
      while ((m = re.exec(sel[1]))) map.set(m[1].toLowerCase(), decodeEntities(m[2]).trim());
    }
    return map;
  })();
  const humanise = (raw) => {
    let x = String(raw || '').trim();
    if (!x) return x;
    // 3-5g → 3.5g ; 1-2oz stays a fraction
    x = x.replace(/(\d)-(\d)g\b/i, '$1.$2g');
    // trailing "-1-2oz" / "-1oz" is a fraction / weight in ounces
    x = x.replace(/-(\d+)-(\d+)oz\b/i, ' ($1/$2oz)');
    x = x.replace(/-(\d+)oz\b/i, ' ($1oz)');
    // "14g-1-2oz" → "14g (1/2oz)" needs a space before the parenthesis
    x = x.replace(/(\dg)\s*\(/i, '$1 (');
    return x.replace(/\s+/g, ' ').trim();
  };
  const out = [];
  for (const v of arr) {
    const attrs = v.attributes && typeof v.attributes === 'object' ? Object.values(v.attributes).filter(Boolean) : [];
    const labels = attrs.map((a) => pretty.get(String(a).toLowerCase()) || humanise(a));
    const label = labels.length ? labels.join(' / ') : (v.sku || '');
    if (!label) continue;
    const price = v.display_price !== undefined ? Number(v.display_price) : (v.display_regular_price !== undefined ? Number(v.display_regular_price) : null);
    out.push({
      name: String(label),
      label: String(label),
      price: price === null || !Number.isFinite(price) ? null : `${price.toFixed(2).replace('.', ',')} €`,
      soldOut: v.is_in_stock === false || v.is_in_stock === 'false' ? true : (v.is_in_stock === true || v.is_in_stock === 'true' ? false : undefined),
      source: 'woo-variations',
    });
  }
  return out;
}

export function extractVariants(html) {
  const embedded = fromEmbeddedVariants(html);
  if (embedded.length >= 1) return embedded;
  const bundle = fromWooBundleJson(html);
  if (bundle.length >= 1) return bundle;
  const woo = fromWooVariations(html);
  if (woo.length >= 1) return woo;
  const buttons = fromQuantityButtons(html);
  if (buttons.length >= 1) return buttons;
  return fromOptions(html);
}

// Some shops do not use <select> or Shopify variants at all: the ladder is a row of buttons
// like "5GR (12,50€/GR)" — a per-gram price, not the pack price. Parse those, and store the
// pack total so the alert shows what the shopper actually pays.
function fromQuantityButtons(html) {
  const text = stripTags(html);
  const re = /(\d{1,4})\s*(GR|G|MG)\s*[\(\[]\s*(\d+[.,]?\d*)\s*€\s*\/\s*(?:GR|G|MG)\s*[\)\]]/gi;
  const out = [];
  const seen = new Set();
  let m;
  while ((m = re.exec(text))) {
    const qty = Number(m[1]);
    const unit = (m[2] || 'GR').toUpperCase();
    const perGram = Number(String(m[3]).replace(',', '.'));
    if (!Number.isFinite(qty) || !Number.isFinite(perGram) || qty <= 0) continue;
    const key = `${qty}${unit}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const total = qty * perGram;
    out.push({
      name: `${qty}${unit}`,
      label: `${qty}${unit}`,
      price: `${total.toFixed(2).replace('.', ',')} €`,
      weight: `${qty}${unit}`,
      perUnit: `${perGram.toFixed(2).replace('.', ',')} €/${unit}`,
      source: 'quantity-buttons',
    });
  }
  return out;
}

function fromOptions(html) {
  const out = [];
  const re = /<option[^>]*>([\s\S]*?)<\/option>/gi;
  let m;
  while ((m = re.exec(html))) {
    const text = stripTags(m[1]);
    const pm = text.match(/(?:[$€£¥₽₹]\s?\d[\d.,]*|\d[\d.,]*\s?(?:[$€£¥₽₹]|EUR|USD))/);
    if (!pm) continue;
    // A weight must be a weight: never a fragment that still carries a price or a bracket.
    const weightMatch = text.match(/\b\d+([.,]\d+)?\s*(?:G|GR|KG)\b/i);
    const weight = weightMatch && !/€/.test(weightMatch[0]) ? weightMatch[0] : null;
    const label = text.replace(pm[0], '').replace(/[()]/g, ' ').replace(/\s+/g, ' ').trim();
    const base = label || weight || 'variant';
    out.push({ name: base || 'variant', price: parsePrice(pm[0])?.text ?? null, weight, source: 'option' });
  }
  return out;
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
    const name = cleanName(text.replace(pm[0], ''));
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

/**
 * Theme cards: <a class="product--title" href="..." aria-label="NAME">NAME</a>
 * with the price in a sibling <span class="product--actual-price ...">…</span>.
 * Used by shops whose theme matches none of the generic card selectors.
 */
function fromThemeCards(html, baseUrl) {
  const out = [];
  const re = /<a[^>]*class="[^"]*product--title[^"]*"[^>]*>/gi;
  let m;
  const base = (() => { try { return new URL(baseUrl).origin; } catch { return ''; } })();
  while ((m = re.exec(html))) {
    const tag = m[0];
    const href = (tag.match(/href="([^"]+)"/i) || [])[1];
    const label = (tag.match(/aria-label="([^"]*)"/i) || [])[1];
    const close = html.indexOf('</a>', m.index);
    const text = close > -1 ? html.slice(m.index + tag.length, close).replace(/<[^>]+>/g, '') : '';
    const name = cleanName((label || text || '').trim());
    if (!name) continue;

    // the price lives near the card: look ahead a little for the actual-price span
    const window = html.slice(m.index, m.index + 4000);
    const priceRaw = (window.match(/product--actual-price[^>]*>([^<]+)</i) || [])[1] || '';
    const priceNum = (priceRaw.match(/([0-9]+[,.]?[0-9]*)\s*€/) || [])[1];

    const url = href ? (href.startsWith('http') ? href : base + href) : null;
    out.push({
      name,
      price: priceNum ? `${priceNum.replace('.', ',')} €` : null,
      weight: null,
      url,
      variants: null,
    });
  }
  // de-duplicate by name, keeping the first
  const seen = new Set();
  return out.filter((p) => (seen.has(p.name) ? false : seen.add(p.name)));
}


/**
 * WooCommerce loop: <h2 class="woocommerce-loop-product__title">NAME</h2>
 * followed by <span class="price"><bdi>59,95&nbsp;&euro;</bdi></span>, inside an
 * <a class="woocommerce-LoopProduct-link" href="…">.
 */
function fromWooCommerce(html, baseUrl) {
  // WooCommerce marks each item with a list item carrying the `product` class. Working per card
  // is the only reliable way to keep title, link and price together — a sliding text window
  // happily pairs one product's name with the next product's URL and price.
  const cards = html.split(/(?=<li[^>]*class="[^"]*\bproduct\b[^"]*")/i).slice(1);
  const out = [];
  const seen = new Set();
  for (const card of cards) {
    const titleHtml = (card.match(/woocommerce-loop-product__title[^>]*>([\s\S]*?)<\//i) || [])[1];
    if (!titleHtml) continue;
    const name = cleanName(stripTags(titleHtml));
    if (!name || seen.has(name)) continue;
    seen.add(name);

    const hrefs = [...card.matchAll(/href="([^"]+)"/g)].map((x) => x[1]);
    const href = hrefs.find((h) => /\/product\/|\/produkt\/|\/produit\//i.test(h)) || null;

    const amounts = [...card.matchAll(/woocommerce-Price-amount[^>]*>([\s\S]*?)<\/span>/gi)]
      .map((x) => decodeEntities(stripTags(x[1])).replace(/\u00a0/g, ' ').trim())
      .filter(Boolean);

    out.push({
      name,
      price: amounts[0] || null,
      priceMax: amounts[1] || null,
      weight: null,
      url: href ? new URL(href, baseUrl).href : null,
      source: 'woocommerce',
    });
  }
  return out;
}

// Some shops do not split their catalogue into pages at all: the "categories" are filter buttons
// over one listing (Lime Grove: Top Shelf / AAAA+ / Small Bud / Hash / Indica / Sativa / Hybrid).
// The facet is written into the product name or slug, so it is recovered from there.
//
// The labels come from lib/catalog/taxonomy.json (grades, formats, strain types, infused/natural),
// the same dictionary the dashboard and alerts use. The old list here tagged every "AAAA" product
// as "AAAA+" and every "Hybride" as French only; it now says exactly what the shop wrote.
import { productTraits } from '../catalog/classify.mjs';

const FACET_ALIASES = { hybride: 'Hybrid', hybrid: 'Hybrid', 'aaaa+': 'AAAA+', 'top shelf': 'Top Shelf', 'small bud': 'Small Bud' };

/** A stored facet ('Hybride' from older versions) compared with today's labels. */
export function sameFacet(a, b) {
  const n = (x) => FACET_ALIASES[String(x || '').toLowerCase()] || String(x || '');
  return n(a).toLowerCase() === n(b).toLowerCase();
}

export function deriveFacets(name, url = '') {
  const t = productTraits(name || '', url || '');
  const out = [t.grade, t.format, t.strain, t.process].filter(Boolean);
  if (/\bhash|\bresine|\bhasch|\bharz\b|\bdry ?sift|\brosin\b/i.test(`${name || ''} ${url || ''}`)) out.push('Hash');
  return [...new Set(out)];
}

export function extractProducts(html, baseUrl = '') {
  if (!html || typeof html !== 'string') return { items: [], via: 'empty' };
  // A <select> of priced sizes means "one product page". On a category page a quick-view size
  // picker looks the same, and used to replace the whole listing with one product's sizes.
  // So options only win when the page has no real listing (JSON-LD list or WooCommerce cards).
  const ld = fromJsonLd(html);
  const opts = fromOptions(html);
  if (opts.length > 1 && ld.length < 2 && fromWooCommerce(html, baseUrl).length < 2) return { items: opts, via: 'options' };
  if (ld.length) return { items: ld, via: 'json-ld' };
  const meta = fromMeta(html);
  if (meta.length) return { items: meta, via: 'meta' };
  const cards = fromCards(html);
  if (cards.length) return { items: cards, via: 'card' };
  const anchors = fromAnchors(html);
  if (anchors.length) return { items: anchors, via: 'anchor' };
  const woo = fromWooCommerce(html, baseUrl);
  if (woo.length) return { items: woo, via: 'woocommerce' };

  const theme = fromThemeCards(html, baseUrl);
  if (theme.length) return { items: theme, via: 'theme-card' };

  return { items: [], via: 'none' };
}
