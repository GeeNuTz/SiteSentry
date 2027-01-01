// Catalog brain: one call from "a shop's home page" to "a named category tree to tick".
import { menuTree, cleanTree, addCategoryLinks, mergeShopifyCollections, treeFromWooCategories, nameTree, siteNameOf, shopPrefix, planWatches, renderTree } from './menu.mjs';
import { detectLang } from './classify.mjs';

export * from './menu.mjs';
export * from './classify.mjs';
export * from './products.mjs';
export { norm, loose, cleanLabel, titleCase, escapeHtml } from './text.mjs';

/**
 * @param {string} html            the shop's home page (or any page carrying the main menu)
 * @param {string} base            its URL
 * @param {object} [opts]
 * @param {Array}  [opts.collections]  Shopify /collections.json `collections` (adds counts + unlisted collections)
 * @param {Array}  [opts.wooCategories] WooCommerce Store API categories (used when the menu is thin)
 * @param {string} [opts.prefix]   override the short shop code ('GV')
 * @param {string} [opts.lang]     override detected language ('fr' | 'de' | 'en')
 */
export function discoverShop(html, base, opts = {}) {
  const siteName = opts.siteName || siteNameOf(html, base);
  const prefix = (opts.prefix || shopPrefix(siteName)).toUpperCase();
  const lang = opts.lang || detectLang(html, base);

  const raw = menuTree(html, base);
  let nodes = addCategoryLinks(cleanTree(raw, base), raw, html, base);
  let via = 'menu';
  if (opts.wooCategories && opts.wooCategories.length) {
    const woo = treeFromWooCategories(opts.wooCategories, base);
    // The Woo API knows every category and its real parent; prefer it when the menu shows fewer.
    if (countUrls(woo) > countUrls(nodes)) { nodes = woo; via = 'woo-categories'; }
  }
  if (opts.collections) { nodes = mergeShopifyCollections(nodes, opts.collections, base); via += '+collections.json'; }
  // Untagged nodes are in the page's language; tagged ones (/en/…) keep their own.
  const langs = new Set();
  const tag = (list) => { for (const n of list) { if (n.url) { n.lang = n.lang || lang; langs.add(n.lang); } tag(n.children); } };
  tag(nodes);
  nameTree(nodes, { prefix, lang });
  return { siteName, prefix, lang, langs: [...langs], via, nodes, render: () => renderTree(nodes), plan: (ids, o = {}) => planWatches(nodes, ids, { siteName, lang, ...o }) };
}

function countUrls(list) { let n = 0; const w = (l) => { for (const x of l) { if (x.url) n += 1; w(x.children); } }; w(list); return n; }
