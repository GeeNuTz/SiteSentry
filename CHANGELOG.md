# Changelog

## [1.0.0] - 2026-11-29

First release as a real project (was the AI Studio app "SiteSentry AI").

### Added

- **Headless watcher** (`watcher/`), no dependencies: `check`, `watch`, `add`, `list`, `test-notify`.
- **Deterministic product extraction** — JSON-LD first (`Product`, `ItemList`, `Offer`,
  `priceSpecification`), then `og:title` + `product:price:amount`, then a conservative anchor
  heuristic. The strategy that won is reported per check.
- **Price-change detection with direction** (↑/↓), added and removed items, cheapest-variant
  de-duplication for pages that list sizes separately.
- **Telegram notifications** with a per-change summary; first run per monitor is a quiet baseline.
- **Persistent state** in `state.json` (mode 600) so restarts do not re-announce everything.
- **14 unit tests** plus an end-to-end run against a live HTTP server.
- `CREDITS.md`, `SOURCES.md`, `LICENSE`, `.env.example`, `monitors.example.json`.

### Changed

- Rebranded "SiteSentry AI" → **SiteSentry** across the app (title, manifest, metadata, package name).
- README rewritten around the watcher, with an explicit before/after table.

### Fixed

- Monitoring no longer depends on an open browser tab (was `localStorage` + `setTimeout` in React).
- Removed the four public CORS proxies (`corsproxy.io`, allorigins, codetabs, thingproxy): they
  leaked every monitored URL to third parties and broke on rate limits.
- No more LLM call per check for parsing — extraction is deterministic and testable.

### Known limits

- Client-rendered shops and bot-protected pages return nothing; reported as
  `no products found (strategy: none)`.
- Name + price only; no stock or variant tracking yet.
