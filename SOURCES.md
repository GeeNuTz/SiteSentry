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
