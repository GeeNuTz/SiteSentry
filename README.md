
> **What this is.** SiteSentry began as the site-watching part of the **Madame Haze** Telegram bot
> (`GeeNuTz/madame-haze`, `bot/lib/sites.mjs`). It was extracted so the engine can run without a bot, a
> Telegram account or a dashboard server: same extraction, diff, stock and discovery code, no chat plumbing.
> Credits for that engine belong to that project; this repo is the standalone shell around it.

# 📦 SiteSentry

> A headless watcher for shop pages: it reports new products, removed products and price changes to
> Telegram. Extraction is deterministic, fetches are direct, and the first run records a baseline
> instead of announcing the whole catalogue.

## 🚀 Key Features

- **Headless watch loop:** `node index.mjs watch` re-checks every monitor on its own interval — no
  browser tab and no UI required.
- **Deterministic extraction:** JSON-LD first (`Product`, `ItemList`, `Offer`, `priceSpecification`),
  then `og:title` + `product:price:amount`, then a conservative anchor heuristic. The strategy that
  won is printed on every check.
- **Changes with direction:** additions, removals and ↑/↓ price moves, with cheapest-variant
  de-duplication for pages that list sizes separately.
- **Quiet baseline:** the first check per monitor stores what is there and sends nothing; alerts
  begin on the second run.
- **Direct fetching:** no public CORS proxy — a monitored URL leaves the machine only as the request
  itself.
- **Persistent state:** `monitors.json` plus `state.json` (mode 600), so a restart does not
  re-announce everything.
- **Optional config UI:** the React app in `app/` edits monitors and adds an AI-assisted “what
  changed” view; the watcher never depends on it.

## 🛠️ Architecture & Tech Stack

| Component | Technology | Purpose |
| :--- | :--- | :--- |
| Watcher CLI | Node.js ≥ 20, ESM (`watcher/index.mjs`) | `check`, `watch`, `add`, `list`, `test-notify` |
| Extraction | `watcher/extract.mjs` | JSON-LD → Open Graph → anchor fallback |
| Diff engine | `watcher/diff.mjs` | added / removed / price direction, variant de-duplication |
| State | `monitors.json`, `state.json` (mode 600) | tracked pages and last-seen products |
| Alerts | Telegram Bot API (`sendMessage`) | one summary per monitor with changes |
| Config UI | React + Vite + Gemini API (`app/`) | edit monitors, optional AI-assisted view |
| Tests | `node:test` | 14 unit tests plus a live-server end-to-end pass |

## ⚙️ Quick Start & Installation

```bash
git clone https://github.com/GeeNuTz/sitesentry.git
cd sitesentry/watcher

cp ../.env.example .env        # then fill in the token + chat id
set -a; . ./.env; set +a       # load them into this shell
npm test                       # 14 checks

node index.mjs add https://shop.example/collection "Example Shop" 30
node index.mjs check           # one pass; the first run records a baseline
node index.mjs watch           # keep running
```

The watcher reads its settings from the environment. Export the two variables yourself, or let your
service manager load the `.env` file.

### Commands

| Command | What it does |
| :--- | :--- |
| `node index.mjs check` | one pass over every enabled monitor |
| `node index.mjs check --id <id>` | one monitor only |
| `node index.mjs watch` | loop, honouring each monitor's `intervalMinutes` |
| `node index.mjs add <url> [name] [minutes]` | add a monitor; the interval defaults to 30 minutes |
| `node index.mjs list` | tracked pages, item count and last check |
| `node index.mjs test-notify` | send a test message to the configured chat |

## ⚙️ Configuration

| Variable | Required | Purpose |
| :--- | :--- | :--- |
| `SITESENTRY_BOT_TOKEN` | for alerts | BotFather token; `BOT_TOKEN` is accepted as a fallback |
| `SITESENTRY_CHAT_ID` | for alerts | destination chat; `CHAT_ID` is accepted as a fallback |
| `SITESENTRY_TIMEOUT_MS` | no | fetch timeout, default `20000` |
| `SITESENTRY_CONFIG` | no | alternate path for `monitors.json` |
| `SITESENTRY_STATE` | no | alternate path for `state.json` |
| `SITESENTRY_UA` | no | User-Agent, default `SiteSentry/1.0 (+local watcher)` |

## Extraction order

1. **JSON-LD** (`schema.org/Product`, `ItemList`, `Offer` incl. `priceSpecification`) — what real
   shops publish for search engines. Most reliable.
2. **Product meta** (`og:title` + `product:price:amount`) — single-product pages.
3. **Anchor heuristic** — any link whose text carries a price; conservative, and it says so.

`node index.mjs check` prints which strategy won (`via json-ld` / `meta` / `anchor`). If a monitor
starts reporting `via anchor` where it used to be `json-ld`, the page changed — visible instead of
silent.

## Watching & notifications

The dashboard is also the watcher: every 60 s (`SITESENTRY_WATCH_MS`) it checks whatever is due, **one site at a
time**, and alerts when something changed. Headless machines run the same loop without the page:

```sh
node cli.mjs watch --every 60     # or --once, for cron
```

Alerts are optional — without them it only logs. `lib/notify.mjs` speaks two protocols:

| variable | what it does |
|---|---|
| `SITESENTRY_TG_TOKEN` | Telegram bot token |
| `SITESENTRY_TG_CHAT` | chat id that receives the alerts |
| `SITESENTRY_WEBHOOK` | any endpoint accepting `{ "text": "…" }` (ntfy, Discord, Slack) |
| `SITESENTRY_WATCH=0` | disable the built-in loop |

Telegram messages are sent in HTML mode and every product name is escaped, so a title containing `<` cannot make
Telegram reject the whole alert.

```
Example Shop
🆕 1 new
  + Steam Deck Dock — 89,00 €
💸 1 price change(s)
  ↓ Steam Deck: 549,00 € → 499,00 €
```

## The config app

```bash
cd app
npm install
npm run dev
```

The app reads `API_KEY` from Vite's environment — put it in `.env.local`. It is rebranded from
“SiteSentry AI” to **SiteSentry** and remains useful for editing monitors and for the AI-assisted
“what changed” view, but the watcher does not depend on it.

## Limits

- JavaScript-rendered shops (client-side product grids) return no products to a plain fetch — the
  watcher says `no products found (strategy: none)` rather than pretending.
- Bot-protected pages (Cloudflare challenges) fail the same way.
- Name and price only; no stock or availability tracking yet.

## 🤝 Credits & Acknowledgments

- **[Google AI Studio](https://aistudio.google.com)** — Google. The original scaffold of the `app/`
  config UI.
- **[React](https://react.dev)** / **[Vite](https://vitejs.dev)** — Meta and the Vite team. The
  config UI runtime and build.
- **[Gemini API](https://ai.google.dev)** — Google. Optional AI assistance inside the app.
- **[Telegram Bot API](https://core.telegram.org/bots/api)** — Telegram. Notification delivery.
- **[lucide-react](https://lucide.dev)** / **[uuid](https://github.com/uuidjs/uuid)** — icons and
  stable ids in the app.
- **[schema.org](https://schema.org)** — the JSON-LD vocabulary shops publish, and the reason a
  monitor can read a page without screen-scraping guesswork.

## License

MIT — see [`LICENSE`](LICENSE).

## Changelog

Every release is listed in [`CHANGELOG.md`](CHANGELOG.md).
