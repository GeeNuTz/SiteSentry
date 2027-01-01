# Changelog

## [1.10.0] - 2027-01-01

### 🔁 Clean history

- History restarts from this snapshot; earlier releases are withdrawn.
- Docs, comments and test fixtures use fictional shops on `.example` domains; the engine is unchanged
  (still byte-identical with the bot's `bot/lib`).
- The companion bot is now called Miss Delta (`miss-delta`); references updated.
- The Telegram chat placeholder is a dummy id.
- **Sold out is always red.** Stock comes from what the shop stated (`lib/stock.cjs`, shared with the bot): a size
  without a flag is unknown (❔), never "in stock"; Shopify product pages are read through `/products/<handle>.js`.
  The page shows sold-out sizes red, not greyed out.
- A missing shop login no longer prints a file path in the error.
- **A paused shop is never contacted**, whichever button asks (the check route answers 409).
- **`retryAt` means "not before"**: a wait longer than the interval was ignored, so backoffs and the startup spread
  did not hold.

## [1.9.9] - 2026-12-14

### 🛒 Shop filter pills are found (gbox.example: Destillat, Extracts, Flowers, Hash, Limited Drop, Vape)

**The bug.** The scan reads a shop's categories from its menu, and the menu reader only reads lists (`<ul><li>`).
gbox.example's menu is just Shop · My account · Gift Cards · Workshop. Its categories are a row of filter
pills above the products (`/?shop_cat=flowers#shop`), outside any list. So the scan found Gift Cards and
Workshop and nothing else, and "Shop" was dropped because it points at the home page.

**The fix.** After the menu, the scan also reads category links anywhere on the page:

- plain links whose address carries a category (`?shop_cat=…`, `?product_cat=…`, `/product-category/…`)
- buttons that only carry a slug (`data-category="flowers"`), using the query key the shop uses elsewhere
- a `<select name="shop_cat">` or category radio buttons

"All products" is skipped, because it is the whole shop. The pills hang under the shop's own **Shop** entry, so
the tree reads *Shop → Destillat, Extracts, Flowers, Hash, Limited Drop, Vape*, plus Gift Cards and Workshop.
One stray link (a banner) is not a filter row, so at least two are needed when the menu already has entries.
Checked against the saved Grand View and limegrove pages: their trees are unchanged.

Engine change (`lib/catalog/menu.mjs`, `lib/catalog/index.mjs`, +1 engine test), byte-identical with Miss Delta 1.38.9.

## [1.9.8] - 2026-12-14

### 📝 Every change to the site list is logged

Adding, removing, renaming, pausing or resuming a site from the dashboard now writes a timestamped line to the
console. For example: `site removed (dashboard): J'en profite → [jenprofite] — …`, and edits list each change
as old → new. Before, deleting sites left no trace at all, so a cleanup and a data loss looked the same.
Restores and "forget" are logged too.

### 🕘 A removed site comes back with its memory

Removing a site no longer deletes what SiteSentry knew about it. It is kept for 30 days (the last 60 removals),
with its items, sizes, sold-out marks, login and settings.

- **Re-add it the normal way.** Scan the shop, tick the page again, and it comes back as if it was never removed:
  same id, name and command, the same items and the same in-stock / sold-out state. The next check only reports
  what really changed while it was gone. The scan tree marks such pages "🕘 removed 3 d ago — comes back with N
  items".
- **Recently removed** below the site list shows what is kept, with **restore** (one click) and **forget**
  (delete for good).

### Engine

`lib/sites.mjs` and `test/engine.mjs` are synced byte for byte with Miss Delta 1.38.8: `removeSite` archives,
`addSite` restores (`{ fresh: true }` starts over), and `removedSites` lists what is kept.

## [1.9.7] - 2026-12-14

### 🔑 Shops behind a login (gbox.example): scan, track and check them logged in

SiteSentry had no way to log in from the app. gbox.example shows a login wall until you log in, so a scan crawled the
login page and found nothing. This release adds logins, and syncs the engine with Miss Delta 1.38.7.

- **Settings → Site logins:**
  - save a shop login (name, username, password, login page), or delete one
  - kept in `.auth.json` in the data folder, mode 600, in the same shape as the bot's
  - passwords are never sent back to the page; leave the field empty to keep the stored one
- **Login next to "Scan the shop":**
  - *automatic* uses the login whose login page is on that shop, so `gbox.example` finds `gbox` by itself
  - also *no login*, or any saved profile
  - every page tracked from that scan is checked with that login, shown as 🔑 on the site
- **A login wall is said as such:** "this shop shows a login page — pick its login profile", and Settings opens on
  Site logins.
- **CLI:** `node cli.mjs tree <url> [--auth gbox]` and `add … [--auth gbox]`. They also find the saved login by
  themselves.
- **Engine** (`lib/sites.mjs`, `lib/auth.mjs`, `lib/catalog/menu.mjs`, byte-identical to the bot's):
  - scans log in, and a login wall is detected
  - `/?shop_cat=flowers`-style categories survive both the menu reader and the crawl
  - account, cart and login pages are never categories
  - the root keeps its slash
  - the crawl ignores the home page's "featured" list

Test: a login wall is reported as such, query-string categories survive, and account pages are never categories.

## [1.9.6] - 2026-12-14

### ⚪ One-size products keep their stock (engine sync with Miss Delta 1.38.6)

- **Engine:** when a product page was read and had no size choice (one product, one price), the stock it had
  just read was thrown away, and the page was fetched again every 10 minutes as if it had failed. Now its stock
  and "only N left" are kept, and the page waits the normal 6 h.
- **Dashboard:** every product shows **in stock**, **sold out** or **stock not read yet**, the same three states
  as the bot's `/list`. Before, only "sold out" was shown.

Test: a one-size product keeps its stock and isn't fetched again for 6 h.

## [1.9.5] - 2026-12-14

### 🐢 Polite to shops that rate-limit (engine sync with Miss Delta 1.38.5)

GV (Shopify) kept SiteSentry and the bot blocked for hours. The log showed requests every 90 s after the shop
had said "retry in an hour", and every request during a block restarts it. The engine (`watcher/lib/sites.mjs`,
byte-identical to the bot's) now:

- **Takes turns per shop.** Every request to a host waits until at least `SITES_HOST_GAP_MS` (default 10 s) after
  the previous one. That covers all watches, the size reader and manual checks. Before, Shop A and Shop B
  went seconds apart.
- **Tests the water after a block.** For 24 h after a shop blocked us, only one watch per shop goes per sweep,
  until the shop answers normally. Before, every watch of that shop followed straight after the first.
- **Stops mid-run when blocked.** If a shop blocks while sizes are being read, the size reader stops instead of
  knocking again.
- **Keeps Shopify and Woo sizes from the feed.** "Sizes" no longer throws away the ladders the feed gave and
  opens 10 product pages (the fastest way to get blocked). On those shops a product page is read only for
  "only N left", at most 2 per check.
- **Gives the real time in the message.** "Retry after HH:MM" now shows when we will ask again (the shop's
  Retry-After or our longer escalation). Before, the log said 15:40 while the dashboard said 07:53.
- **Forgets a block after a normal answer.** Strikes and the "recently blocked" mark are cleared when the shop
  answers normally.

Tests: 2 new engine tests (one watch per shop after a block; the message time is the real cooldown).

## [1.9.4] - 2026-12-14

### ⚙️ Settings in the app: optional Telegram alerts, updates, data folder

SiteSentry needs no bot. Without one, changes show in the dashboard only. Telegram alerts are an option you can
now set up from the app instead of only through environment variables.

- **Settings** section at the bottom of the dashboard:
  - **Telegram alerts:**
    - The bot token from @BotFather and the chat id or @channel, with **Send a test**.
    - Saved in `config.json` in the data folder (mode 600) and shown masked.
    - `SITESENTRY_BOT_TOKEN` / `SITESENTRY_CHAT_ID` still work and win over the panel, which says so when they
      are set.
  - **Updates:** checks GitHub Releases (`SITESENTRY_REPO`) at most once an hour.
  - **Data folder:** where everything is stored.
- `runner.mjs`: `telegramSettings()` and `saveTelegramSettings()`. The token and chat are read on every send, so
  a change in Settings takes effect without a restart.
- New API routes: `GET`/`POST /api/settings`, `POST /api/settings/test` and `GET /api/updates`.
- **Removed the v1 leftovers** nothing imported: `watcher/diff.mjs`, `watcher/extract.mjs`,
  `watcher/test/diff.test.mjs` and `watcher/test/extract.test.mjs`. The engine tests (`test/diff.mjs`,
  `test/extract.mjs`) cover the same ground against `lib/`.
- `desktop/package.json` is the app's version again (1.9.4). 1.9.3 left it at 1.9.2.
- README: Telegram is described as optional, with the Settings panel as the easy way.

## [1.9.3] - 2026-12-14

### 🚀 Crawled shops get the menu scan's names, and duplicates are refused

- when the menu scan finds nothing, the crawl result is passed through `shopFromCrawl()` so names, shortcuts and
  language groups still come out right (no more "J'en profite →" sites)
- `POST /api/sites` refuses a page that is already tracked (`www.`, trailing slash and query ignored) with **409**
  instead of silently creating a duplicate that doubles every alert
- desktop packaging metadata aligned with the watcher

## [1.9.2] - 2026-12-14

### 🔄 Engine sync with Miss Delta 1.38.2

`watcher/lib/sites.mjs` and `watcher/lib/catalog/` are byte-identical to the bot's copies again: shop scan names and
language groups, ten size ladders per check, richer stock events.

## [1.9.1] - 2026-12-13

### 🚀 One runtime, as the handover specifies

- **`watcher/runner.mjs` is the runtime**: `SITESENTRY_DATA` (desktop gets a writable folder), the alert **outbox**
  with retry, per-site **locks**, the scheduler, and Telegram via `SITESENTRY_BOT_TOKEN` / `SITESENTRY_CHAT_ID`
  (falling back to `BOT_TOKEN` / `CHAT_ID`)
- **one sender**: `watcher/lib/notify.mjs` deleted; only `runner.mjs` talks to Telegram
- **one check path**: `serve.mjs` and `cli.mjs` call `runSiteCheck()` / `startWatching()` / `sweep()`; neither calls the
  engine's check directly
- **`watcher/lib/` is byte-identical to the bot's `bot/lib/`** (only `theme-flip.mjs` is bot-only) — the bot's 1.35.1
  loader fix is copied here, so the "keep in sync" comment is now true
- `watcher/test/runner.mjs` added: data dir, one alert path, no double checks, outbox retry — **62 assertions** green
- the banner reads the version from `package.json` instead of a hardcoded `1.6.0`

## [1.9.0] - 2026-12-13

### 🚀 Claude's SiteSentry, adopted whole

Previous releases took the shared engine but kept a second runtime of my own. This one replaces that with the
runtime from the handover (`runner.mjs`) so there is one implementation:

- **`watcher/runner.mjs`**: data directory (`SITESENTRY_DATA`) for the desktop build, the alert **outbox** with retry,
  per-site **locks**, the watch loop, and Telegram via `SITESENTRY_BOT_TOKEN` / `SITESENTRY_CHAT_ID` (falling back to
  `BOT_TOKEN` / `CHAT_ID`)
- **`serve.mjs` / `cli.mjs`** are his versions: same dashboard features (token, `PATCH`, change list, auto-refresh) on
  top of the runner, `cli watch` included
- **`desktop/`** uses the writable data directory instead of writing inside the app bundle
- version folders (`v1.1.0` … `v1.8.0`) removed — tags do that job
- safety tests adapted to his loader: no backup → throws; with a `.bak` → uses the backup

Suite: **58 assertions** + engine, all passing. Started locally: `page 200`, `api 200`, `watching every 30 s`.

## [1.6.0] - 2026-12-13

### 🚀 Major update: one engine with the bot, it actually watches, and it understands shops

- **The engine is the bot's engine.** `watcher/lib/` is identical to `bot/lib/` in Miss Delta (sites, auth,
  net, extract, diff, catalog). The 1.5 copies had drifted (368 lines) and the tests tested the wrong copy.
- **It watches.** 1.5 had no scheduler and no notifier in the dashboard/CLI pipeline: nothing was ever
  checked unless clicked, and no alert was ever sent. `serve.mjs` now checks every 30 s; `cli.mjs watch`
  does the same headless; alerts go to Telegram with a retry queue.
- **Scan the shop**: the dashboard reads the shop's own menu and shows its categories as a tree, named
  `Shop A Δ-9 (fleurs)` with a shortcut. In 1.5, "add" on a found category tracked the pasted URL under
  the category's name.
- **Stock alerts**: back in stock, out of stock (including unlisted), per-size sold out with what remains,
  "only N left".
- **Fixed**: shelf-pinned sites reported 0 items; Shopify sizes/stock overwritten by old data; WooCommerce
  category pages returned the whole shop; a damaged `sites.json` was replaced by an empty one; a slow
  check undid dashboard edits; `SITESENTRY_TOKEN` stopped the page from loading; Windows paths; HTML in
  alerts; logins (Windows path, double requests, redirects).
- **Dashboard**: auto-refresh, pause/resume, interval, last change, sizes with "N left", request guard
  (Host / Origin / JSON) like the bot.
- **Desktop**: data in the user profile; `watcher/` actually packaged (extraResources); waits for the server.
- **Removed**: the v1.0 watcher (`index.mjs`, `monitors.json`, `state.json`), duplicate root `extract.mjs` /
  `diff.mjs`, and the `v1.x.y/` version folders (git tags keep history). The React app moved to `legacy/app/`.
- **CI** runs the syntax check and all 40 tests.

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

Verified end to end on a temp port: add Lime Grove → check → **14 items, 1 ladder**, dashboard served.

### 📝 Notes

- `app/` (the old React dashboard) is no longer the way in; it is kept until the new UI proves itself.
- Everything runs on `lib/sites.mjs`, the same engine as the bot.

## [1.1.0] - 2026-12-13

### 🚀 The engine is now the one that actually runs

The watcher was a second, older implementation of the same idea. It has been replaced with the engine the
Telegram bot uses in production (`miss-delta/bot/lib/sites.mjs`), lifted verbatim so there is one behaviour,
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

