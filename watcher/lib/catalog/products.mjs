// Product understanding: clean name, stable identifier, grade/format/cannabinoid, sizes, €/g.
import { loose, norm, titleCase, slug, slugWords } from './text.mjs';
import { productTraits } from './classify.mjs';

// ---------------------------------------------------------------- prices

/**
 * '55,55 €', '€55.55', 'dès 55,00 €', 'À partir de 8,00 €', 'ab 10,00 €', '1.234,50 €'.
 * Returns { amount, currency, from } where `from` means "starting at" (cheapest size).
 */
export function parsePrice(text) {
  if (text == null) return null;
  if (typeof text === 'number') return { amount: text, currency: null, from: false };
  const t = String(text);
  // \b does not work next to 'à'/'è' in JS regexes, so match on whitespace boundaries instead.
  const from = /(^|\s)(d[eè]s|[aà] partir de|ab|from|starting at|desde)(\s|$)/i.test(t);
  const currency = /€|eur/i.test(t) ? 'EUR' : /\$|usd/i.test(t) ? 'USD' : /£|gbp/i.test(t) ? 'GBP' : /chf/i.test(t) ? 'CHF' : null;
  const m = t.match(/\d{1,3}(?:[ .  ]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?/);   // '1 000,00 €' (Leaf Gold)
  if (!m) return null;
  let n = m[0].replace(/[   ]/g, '');
  // '1.234,50' -> European thousands; '1,234.50' -> English thousands; '55,55' -> decimal comma
  if (/\.\d{3},/.test(n)) n = n.replace(/\./g, '').replace(',', '.');
  else if (/,\d{3}\./.test(n)) n = n.replace(/,/g, '');
  else n = n.replace(',', '.');
  const amount = Number(n);
  return Number.isFinite(amount) ? { amount, currency, from } : null;
}

export function formatPrice(amount, currency = 'EUR') {
  if (amount == null || !Number.isFinite(amount)) return '—';
  const s = amount.toFixed(2).replace('.', ',');
  return currency === 'EUR' || !currency ? `${s} €` : `${s} ${currency}`;
}

// ---------------------------------------------------------------- sizes

const OZ = 28.3495;
const FRACTIONS = { '1/8': 0.125, '1/4': 0.25, '1/2': 0.5, '3/4': 0.75 };

/**
 * Understands every way shops write a size:
 *   3,5 g · 3.5g · 10gr · 10 grammes · 5 Gramm · 50 G · 1 ml · 1/8 oz · 1 oz · 2 pcs · 3 pièces · 5 Stück · x10 · lot de 3
 * Returns { grams?, ml?, pieces?, label } or null. `label` is the normalised display form ('3.5 g').
 */
export function parseSize(text) {
  // Not loose(): it drops ',' and '/', which turns '3,5 g' into '5 g' and '1/8 oz' into '8 oz'.
  // Slug-style labels (Delta-lab: '3-5g-1-8oz', '14g-1-2oz'): a dash before g is a decimal point,
  // a dash before oz is a fraction bar.
  const t = String(text || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/\b(\d)-(\d{1,2})(?=\s*(?:g|gr|grams?)\b)/g, '$1.$2')
    .replace(/\b(\d)-(\d)(?=\s*oz\b)/g, '$1/$2')
    .replace(/(\d),(\d)/g, '$1.$2').replace(/\s+/g, ' ');
  let m;
  // grams win when both are written ('3.5g-1/8oz'): that is the size the shop actually weighs
  const g = t.match(/(\d+(?:\.\d+)?)\s*(?:g|gr|grs|grams?|grammes?|gramm|gramos?)\b/);
  if (g) { const grams = Number(g[1]); return { grams, label: `${fmt(grams)} g` }; }
  if ((m = t.match(/(\d+\/\d+|\d+(?:\.\d+)?)\s*(?:oz|ounces?|unzen?)\b/))) {
    const q = FRACTIONS[m[1]] ?? Number(m[1]);
    const grams = Math.round(q * OZ * 100) / 100;
    return { grams, label: `${m[1]} oz` };
  }
  if ((m = t.match(/(\d+(?:\.\d+)?)\s*(?:kg|kilos?|kilogrammes?|kilogramm)\b/))) {
    const grams = Number(m[1]) * 1000;
    return { grams, label: `${grams} g` };
  }
  if ((m = t.match(/(\d+(?:\.\d+)?)\s*(?:g|gr|grs|grams?|grammes?|gramm|gramos?)\b/))) {
    const grams = Number(m[1]);
    return { grams, label: `${fmt(grams)} g` };
  }
  if ((m = t.match(/(\d+(?:\.\d+)?)\s*(?:ml|millilit(?:er|re)s?)\b/))) {
    const ml = Number(m[1]);
    return { ml, label: `${fmt(ml)} ml` };
  }
  if ((m = t.match(/(\d+)\s*(?:pcs?|pieces?|pi.ces?|stuck|stk|units?|unites?|x)\b/)) || (m = t.match(/\bx\s*(\d+)\b/)) || (m = t.match(/\blot de (\d+)\b/))) {
    const pieces = Number(m[1]);
    return { pieces, label: `${pieces} pcs` };
  }
  return null;
}

function fmt(n) { return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100); }

/** €/g (or €/ml, €/pc) so a 3.5 g and a 50 g offer can be compared. */
export function unitPrice(amount, size) {
  if (!size || !Number.isFinite(amount)) return null;
  if (size.grams) return { value: Math.round((amount / size.grams) * 100) / 100, unit: 'g' };
  if (size.ml) return { value: Math.round((amount / size.ml) * 100) / 100, unit: 'ml' };
  if (size.pieces) return { value: Math.round((amount / size.pieces) * 100) / 100, unit: 'pc' };
  return null;
}

// ---------------------------------------------------------------- names

// Removed from the display name because they become tags instead.
const STRIP = [
  /\s[–—-]\s*\d+(?:[.,]\d+)?\s*%.*$/i,                                  // Delta-lab: ' – 23.87% Natural Exotik, Grade AAAA'
  /\b(?:grade|qualit[eé]t?)\s*a{2,5}\+*/gi,
  /\b(?:natural|naturel(?:le)?|infused|infus[eé]e?|exoti[ck]s?)\b/gi,
  /\b\d+(?:[.,]\d+)?\s*(?:g|gr|grammes?|gramm|ml|oz)\b/gi,            // weights belong to sizes (first, so 'Blüten 5 g' ends in 'Blüten')
  /\((?:[^()]*(?:\b(?:delta|d9|thca?|cbd|hhc)\b|Δ)[^()]*)\)/gi,        // '(Δ-9 THC)', '(CBD)'
  /\b(?:top[ -]?shelf|small[ -]?buds?|popcorn|indoor|outdoor|greenhouse|exotic)\b/gi,
  /(?:^|\s)s\.\s?b\.(?=\s)/gi,                                         // 'S.B. Tonic Kush'
  /\ba{3,5}\+*(?=\s|$|[^a-z])/gi,                                      // AAA, AAAA+
  /\b(?:fleurs?|flowers?|bl[uü]ten|weed)\b(?=\s*(?:thca?|cbd|hhc|usa|$))/gi,
  /\b(?:delta[- ]?9|Δ[- ]?9|d9|thca|thc|cbd|hhc)\b/gi,
  /\b(?:usa|france|europe)\b/gi,
  /[Δ]-?\s*9/g,
  /^\s*(?:flowers?|fleurs?|bl[uü]ten|weed)\s+(?=\S)/i,                  // 'THCA Flower Black Cherry' -> 'Black Cherry'
];

/** 'GÉLATO 41 (Δ-9 THC)' -> 'Gélato 41'; 'S.B. TONIC KUSH (CBD)' -> 'Tonic Kush'. */
export function cleanProductName(name) {
  let n = ` ${String(name || '')} `;
  for (const re of STRIP) n = n.replace(re, ' ');
  n = n.replace(/[·|–—]+/g, ' ').replace(/\(\s*\)/g, ' ').replace(/\s+/g, ' ').replace(/^[\s\-:,]+|[\s\-:,]+$/g, '').trim();
  return titleCase(n) || titleCase(String(name || '').trim());
}

/**
 * Stable identifier for a product, the same in every shop:
 *   strain + cannabinoid + format  ->  'gelato-41|d9', 'tonic-kush|cbd|small-bud'
 * Diffs key on this instead of the raw name, so 'GELATO 41' -> 'Gélato 41' is not "removed + added".
 */
export function productKey(name, url = '') {
  const t = productTraits(name, url);
  const base = slug(cleanProductName(name)
    .replace(/[éèê]/g, 'e'), 48) || slug(slugWords(url), 48);
  return [base, t.qualifier && t.qualifier.key, t.format && slug(t.format)].filter(Boolean).join('|');
}

/**
 * Everything the dashboard and the alerts need about one product.
 * `variants` are [{label, price, soldOut}] as the engine already stores them.
 */
export function describeProduct({ name, url = '', price = null, variants = [] }) {
  const traits = productTraits(name, url);
  const sizes = (variants || []).map((v) => {
    const size = parseSize(v.label) || parseSize(v.name);
    const p = parsePrice(v.price);
    const per = p ? unitPrice(p.amount, size) : null;
    return {
      label: size ? size.label : String(v.label || v.name || '').trim(),
      grams: size?.grams ?? null, ml: size?.ml ?? null, pieces: size?.pieces ?? null,
      price: p ? p.amount : null, currency: p?.currency || 'EUR',
      perUnit: per, soldOut: !!v.soldOut,
    };
  }).sort((a, b) => (a.grams ?? a.ml ?? a.pieces ?? 0) - (b.grams ?? b.ml ?? b.pieces ?? 0));

  const listed = parsePrice(price);
  const inStock = sizes.filter((s) => !s.soldOut && s.price != null);
  const cheapest = inStock.length ? inStock.reduce((a, b) => (a.price <= b.price ? a : b)) : null;
  const bestPerGram = inStock.filter((s) => s.perUnit && s.perUnit.unit === 'g')
    .reduce((a, b) => (!a || b.perUnit.value < a.perUnit.value ? b : a), null);

  return {
    key: productKey(name, url),
    name: cleanProductName(name),
    rawName: name,
    url,
    grade: traits.grade, format: traits.format, process: traits.process, cultivation: traits.cultivation, strain: traits.strain,
    cannabinoid: traits.qualifier ? traits.qualifier.label : null,
    fromPrice: cheapest ? cheapest.price : listed ? listed.amount : null,
    sizes,
    bestPerGram: bestPerGram ? { label: bestPerGram.label, value: bestPerGram.perUnit.value } : null,
    soldOut: sizes.length ? sizes.every((s) => s.soldOut) : null,
  };
}

/** One alert line: 'Gélato 41 · Top Shelf · Small Bud · Δ-9 — from 12,25 € · 3.5 g / 10 g / 20 g (best 6,50 €/g at 20 g)' */
export function productLine(d, { sizes = true } = {}) {
  const tags = [d.grade, d.format, d.cannabinoid].filter(Boolean).join(' · ');
  const head = tags ? `${d.name} · ${tags}` : d.name;
  const price = d.fromPrice != null ? ` — ${d.sizes.length > 1 ? 'from ' : ''}${formatPrice(d.fromPrice)}` : '';
  const ladder = sizes && d.sizes.length
    ? ` · ${d.sizes.map((s) => (s.soldOut ? `~${s.label}~` : s.label)).join(' / ')}` : '';
  const best = d.bestPerGram && d.sizes.length > 1 ? ` (best ${formatPrice(d.bestPerGram.value)}/g at ${d.bestPerGram.label})` : '';
  return `${head}${price}${ladder}${best}`;
}

export { norm };
