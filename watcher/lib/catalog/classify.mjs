// Category, qualifier and language classification, driven by taxonomy.json.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { norm, loose, rx, slugWords } from './text.mjs';

const TAX_FILE = fileURLToPath(new URL('./taxonomy.json', import.meta.url));
let TAX = JSON.parse(readFileSync(TAX_FILE, 'utf8'));

/** Swap the dictionary at runtime (dashboard edits, tests). */
export function setTaxonomy(t) { TAX = t; }
export function taxonomy() { return TAX; }

export const LANGS = ['en', 'fr', 'de'];

function firstMatch(list, text) {
  if (!text) return null;
  for (const entry of list) if (rx(entry.match).test(text)) return entry;
  return null;
}

/** Which cannabinoid a label or name is about: Δ-9, THCA, HHC, CBD, THC. */
export function qualifierOf(text) {
  const q = firstMatch(TAX.qualifiers, norm(text));
  return q ? { key: q.key, label: q.label, code: q.code } : null;
}

/**
 * Classify a shop category.
 * The label wins; the URL slug is only consulted when the label says nothing
 * ('CBD' links to /fleurs-cbd-premium-usa, so the slug supplies 'flower').
 */
export function classifyCategory(label, url = '') {
  const l = norm(label);
  const s = slugWords(url);
  let cat = firstMatch(TAX.categories, l);
  let source = cat ? 'label' : null;
  if (!cat && s) { cat = firstMatch(TAX.categories, s); if (cat) source = 'url'; }
  const qual = qualifierOf(l) || qualifierOf(s);
  return {
    key: cat ? cat.key : null,
    code: cat ? cat.code : null,
    names: cat ? cat.names : null,
    qualifier: qual,
    source,
    info: !cat && rx(TAX.infoPages).test(`${l} ${s}`),
  };
}

/** Category name in one language, falling back to English. */
export function categoryName(key, lang = 'en') {
  const c = TAX.categories.find((x) => x.key === key);
  if (!c) return null;
  return c.names[lang] || c.names.en;
}

/**
 * Shop language: <html lang>, og:locale, TLD, then a vote on the menu words.
 * Only en/fr/de are distinguished; anything else falls back to en.
 */
export function detectLang(html = '', url = '') {
  const tag = (html.match(/<html[^>]*\blang=["']?([a-z]{2})/i) || [])[1]
    || (html.match(/og:locale["'][^>]*content=["']([a-z]{2})/i) || [])[1];
  if (tag && LANGS.includes(tag.toLowerCase())) return tag.toLowerCase();
  try {
    const tld = new URL(url).hostname.split('.').pop();
    const byTld = { fr: 'fr', be: 'fr', lu: 'fr', de: 'de', at: 'de', ch: 'de' }[tld];
    if (byTld) return byTld;
  } catch { /* no url */ }
  const t = norm(html.replace(/<[^>]+>/g, ' ').slice(0, 200000));
  const score = {
    fr: (t.match(/\b(fleurs|resines|produits|livraison|panier|nos|des|tous)\b/g) || []).length,
    de: (t.match(/\b(bluten|produkte|versand|warenkorb|unsere|und|alle)\b/g) || []).length,
    en: (t.match(/\b(flowers|products|shipping|cart|our|and|all)\b/g) || []).length,
  };
  return Object.entries(score).sort((a, b) => b[1] - a[1])[0][1] > 0
    ? Object.entries(score).sort((a, b) => b[1] - a[1])[0][0] : 'en';
}

/** Grade, format, cultivation and strain type of a product, from its name and URL. */
export function productTraits(name, url = '') {
  const text = `${loose(name)} ${slugWords(url)}`;
  const pick = (list) => { const e = firstMatch(list, text); return e ? e.label : null; };
  return {
    grade: pick(TAX.grades),
    format: pick(TAX.formats),
    cultivation: pick(TAX.cultivation),
    strain: pick(TAX.strainTypes),
    process: pick(TAX.process || []),
    qualifier: qualifierOf(name) || qualifierOf(slugWords(url)),
  };
}

export function noisePattern() { return rx(TAX.noise); }
export function gradePatterns() { return [...TAX.grades, ...TAX.formats, ...TAX.cultivation, ...TAX.strainTypes]; }
