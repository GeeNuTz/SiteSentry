# Changelog

## [1.8.0] - 2026-12-13

### 🚀 The bot's engine, plus a dashboard that watches

The shared engine from Madame Haze 1.35.0 is now in `watcher/lib/` — the same code, one copy:

- **catalogue brain** (`lib/catalog/`): categories read from the shop's own menu at any depth, named
  `GV Flower Δ-9 (fleurs)`, with stable shortcuts; products named without the grade/percent tail, `AAAA` kept as written,
  sizes `3-5g-1-8oz` → `3.5 g`, `€/g` per size
- **WooCommerce Store API** for sizes, so Delta-lab arrives complete instead of "sizes pending"
- **stock events**: unlisted → out of stock, relisted → back in stock, per-size sold out, `only N left` where the source
  proves it
- **39 new tests** (`test/catalog.mjs`, fixtures from Golden Vibe and Leaf Gold), suite now 57 assertions
- the loader keeps a **damaged `sites.json`** instead of silently continuing on an older backup — the bug that lost
  eleven delta-lab sites on the bot
- dashboard, watch loop, notifier and `PATCH` from 1.7.x are unchanged and still work

## [1.7.2] - 2026-12-13

### 🐛 The token link printed nothing to click

The startup line was `http://127.0.0.1:8789/?token=` — the parameter existed, the value did not, so the "convenience"
link still gave you 401. It prints the real token now (verified: `?token=abc123` → 200, cookie set).

## [1.7.1] - 2026-12-13

### 🐛 The dashboard could not actually manage anything

The review of the page found two real bugs and three gaps; all five are fixed.

- **"Find categories" tracked the wrong URL**: `addOne` posted the URL from the input box, so adding "Flowers" tracked
  the page you had pasted. It now uses the category's own URL (and no longer requires the checkbox that did nothing).
- **The token link did not work**: the server only accepted `x-sitesentry-token`, so `/?token=…` returned 401. The token
  is accepted from the query (and stored as a `SameSite=Strict` cookie) or the header; the page shell, manifest and
  service worker always load.
- **Auto-refresh**: the page reloads its data every 60 s instead of showing yesterday's state until you click.
- **Changes are visible**: `lastDiff` was stored and never shown — each site now has a collapsible list of new, gone,
  price and renamed items.
- **Interval, pause and edit** per site (`PATCH /api/sites/:id`), and the add form takes an interval instead of
  silently using 300 minutes.
- Product display cap raised 40 → 200.

## [1.7.0] - 2026-12-13

### 🚀 It actually watches now, and the loader stops destroying data

The review was right about the biggest hole: the standalone app had `dueSites()` and `changeMessage()` but **no loop
and no notifier** — it only checked when you pressed a button.

- **watch loop in `serve.mjs`**: every 60 s (`SITESENTRY_WATCH_MS`), `dueSites()` in order, one site at a time, alerts
  sent on change. Disable with `SITESENTRY_WATCH=0`.
- **`cli.mjs watch [--every 60] [--once]`** for headless machines.
- **`lib/notify.mjs`**: Telegram (`SITESENTRY_TG_TOKEN` + `SITESENTRY_TG_CHAT`, HTML-escaped so a product name with ``
  cannot break the alert) and a generic webhook (`SITESENTRY_WEBHOOK`, works for ntfy/Discord/Slack).
- **Facets fixed properly**: derived on the fresh items *before* filtering and diffing. A shelf-pinned site used to
  compare an empty facet list and report `count 0`.
- **Shopify/Woo variants and stock are kept** through the merge instead of being dropped and re-fetched page by page.
- **A corrupt `sites.json` is backed up and throws** instead of being silently replaced by an empty file.
- **Merge-on-save**: a check that takes seconds no longer undoes a site you added in the meantime.
- **Windows paths**: `fileURLToPath` for `.auth.json` (`/C:/Users/…` no longer breaks it).
- **CI** runs `node --check` over every module and `npm test` (14 `node:test` + 7 engine assertions).

## [1.6.0] - 2026-12-13

### 🚀 Cleanups from the review that were real

- **Facet filtering moved before the diff.** A shelf-pinned site (`Top Shelf`, `AAAA+`) diffed the whole page and
  filtered afterwards, so it could alert about products it does not track.
- **No more double fetch.** `fetchAuthed` fetched every page twice even when the session was fine — that doubled the
  request count, which is what shops rate-limit. It reuses the first response unless a re-login actually happened.
- **Desktop picks a free port** instead of assuming 8789, so a second instance or a running dashboard cannot leave a
  blank window.
- **Legacy pipeline parked under `legacy/`** (`app/`, the old `index.mjs`, its sample config) with a README explaining
  why. One state format remains: `data/sites.json`.

Not done, and honestly not needed today: the review's `*_2.mjs` / `README_2.md` / `monitors.json` files **do not
exist** in this repository.

## [1.5.0] - 2026-12-13

### 🚀 It ships as a desktop app

`desktop/` is an Electron shell around the **same** dashboard: it starts `watcher/serve.mjs` in-process and loads
that page, so there is one UI and one engine — the app cannot drift from the browser view.

- `desktop/main.mjs` — one window, external links go to the real browser, server killed on quit
- `desktop/package.json` — `electron-builder` targets: **AppImage** (Linux), **NSIS + portable .exe** (Windows),
  **dmg** (macOS)
- `.github/workflows/desktop.yml` — builds each artefact on its own OS when a `v*` tag is pushed

```sh
cd desktop && npm install && npm run dist     # or: npm start, to run it without packaging
```

Honest state: the shell and the pipeline exist and are syntactically valid; **no artefact has been built yet** —
that needs `npm install` + a per-OS runner, which is the first thing CI will do on the next tag.

## [1.4.2] - 2026-12-13

### 🐛 All six controls now explain themselves

`remove` and the per-category `add` were still bare. Every button on the dashboard carries a tooltip.

## [1.4.1] - 2026-12-13

### 🐛 Two buttons slipped the tooltip pass

`check` and `sizes` are inside a template literal, so the first replacement missed them. They now carry the same
hover text as the rest.

## [1.4.0] - 2026-12-13

### 🚀 Every control says what it does

Hover text on all of them: Track ("start watching this URL on its interval"), Find categories
("ask the shop what sections it has"), check ("read the page now, using the cached ladders"), sizes
("re-read every product page, ignoring the 6 h cache"), remove, and the per-category add.

## [1.3.0] - 2026-12-13

### 🚀 Double-click to run, and it installs on a phone

- **`start.sh`** (Linux) and **`start.bat`** (Windows): double-click, it starts the server and opens the browser.
  Missing Node? It says so instead of flashing a console and closing.
- **`SiteSentry.desktop`** for a Linux application menu entry.
- **`node serve.mjs --open`** opens the browser itself; `--open` is what the launchers use.
- **Installable / home-screen**: `/manifest.webmanifest`, `/icon.svg` and a service worker that keeps the shell
  usable offline but never caches `/api/` (a stale dashboard is worse than none).

### 📝 Notes

- Full PWA *install* (Chrome's "Install app") needs HTTPS or `localhost`. Over plain `http://192.168.x.x` the
  browser still offers **Add to Home screen** as a shortcut — same view, no service worker.
- No installer binary yet. `--open` + the two scripts are what "double-clickable" means today; a packaged binary
  (Node SEA or Electron) is in the TODO if it needs to run without Node installed.
## [1.2.0] - 2026-12-13

### 🚀 It has a dashboard now

A CLI is not a product: there was no way to add a site, see what it found, or read a ladder without typing
commands. The answer is **not** to rebuild the React app (a build step on every machine) but the pattern that
already works: **one server file, one UI string, no bundler**.

```sh
cd watcher
node serve.mjs                          # http://127.0.0.1:8789
SITESENTRY_PORT=9000 SITESENTRY_TOKEN=secret node serve.mjs
```

- **Add** a shop or category URL, optionally name it, `Track`
- **Find categories** — the same discovery the bot uses (Shopify collections, Woo Store API, page links, facets)
- Per site: item count, how many carry size ladders, out-of-stock count, last check, the actual error if any
- Per product: linked name, shelf facets, sold-out sizes struck through, the ladder prices
- `check` and `sizes` buttons (sizes ignores the variant cache), `remove`
- Optional bearer token via `SITESENTRY_TOKEN`

Verified end to end on a temp port: add Leaf Gold → check → **14 items, 1 ladder**, dashboard served.

### 📝 Notes

- `app/` (the old React dashboard) is no longer the way in; it is kept until the new UI proves itself.
- Everything runs on `lib/sites.mjs`, the same engine as the bot.

## [1.1.0] - 2026-12-13

### 🚀 The engine is now the one that actually runs

The watcher was a second, older implementation of the same idea. It has been replaced with the engine the
Telegram bot uses in production (`madame-haze/bot/lib/sites.mjs`), lifted verbatim so there is one behaviour,
not two:

- **stock from the collection JSON** — a sold-out product is marked without opening its page
- **facet pinning** — a site can track one grade ("Top Shelf") instead of the whole listing
- **auth-aware ladder fetch** — gated shops get their login profile, per site
- **atomic `sites.json` writes**, 10-minute retry after a failure, 60-minute backoff on `429`
- **`discoverCollections`** — Shopify collections, WooCommerce Store API, page links, facets

### 🛠️ Interface

```sh
node cli.mjs list
node cli.mjs add <url> [name] [minutes]
node cli.mjs check [--id X] [--refresh]
node cli.mjs discover <url>
```

- `watcher/lib/` holds the engine (`sites.mjs`, `net.mjs`, `auth.mjs`, `vendor/{extract,diff}.mjs`)
- `watcher/cli.mjs` is the standalone entry point; no bot, no Telegram, no dashboard required
- `watcher/test/engine.mjs` proves it runs on its own (7 assertions)

### 📝 Notes

- `watcher/index.mjs` (the old CLI) is kept for reference until the dashboard is rewired; new work goes through
  `cli.mjs`.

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

