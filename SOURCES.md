# Sources

| # | Type | Source | Used for |
|---|---|---|---|
| 1 | source code | `GeeNuTz/SiteSentry` (cloned 2026-11-29) | the app in `app/`; its `services/proxyService.ts` is the CORS-proxy design being replaced |
| 2 | official docs | <https://schema.org/Product> · <https://schema.org/Offer> | which JSON-LD fields the extractor reads |
| 3 | official docs | <https://developers.google.com/search/docs/appearance/structured-data/product> | the `priceSpecification` / `offers` shapes real shops publish |
| 4 | official docs | <https://core.telegram.org/bots/api#sendmessage> | notification call and its error shape |
| 5 | measured | local end-to-end run, 2026-11-29 | baseline → no change → CHANGED across three passes against a live server |
| 6 | measured | `npm test` in `watcher/` | 14/14 pass (extraction and diff behaviour) |

The "why" in `README.md` (proxies leaking URLs, tab-open monitoring) is read from rows 1 and 5, not assumed.

## Inhale — full read, 2026-11-29

| # | Type | Source (file:line) | Finding |
|---|---|---|---|
| 7 | source code | `app/App.tsx:27-63` | state in `localStorage`: `sentry_tasks`, `sentry_logs`, `sentry_templates`, `sentry_webhook` |
| 8 | source code | `app/App.tsx:70-151` | notifications rely on the browser `Notification` API plus a **Wake Lock** — the tab must stay open and the screen awake |
| 9 | source code | `app/services/geminiService.ts:5,33` | `process.env.API_KEY` in a browser bundle, model `gemini-2.5-flash`, JSON-schema response — needs a key the shipped app does not have |
| 10 | source code | `app/services/proxyService.ts` | four public CORS proxies — the reason the watcher was rewritten to fetch directly |
| 11 | measured | `bot` integration, 2026-11-29 | the same extract/diff engine now runs inside the bot: add → baseline → change → alert |
| 12 | official docs | Shopify AJAX API, `/products/<handle>.js` | per-variant `available` — stock for Shopify product pages (`shopifyProductStock`) |
| 13 | measured | bot phone `/api/sites`, 2027-01-01 | pages without a stock flag were stored as in stock; `lib/stock.cjs` keeps unknown as unknown, sold out is always red |

**Verdict:** the watcher engine is the usable part and now lives inside the bot; the AI Studio app is a
config UI that cannot monitor on its own.
