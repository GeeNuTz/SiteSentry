# SiteSentry

Watch shop pages for **new products, removed products and price changes** — and get told on your
phone. Two parts:

```
sitesentry/
├── watcher/   the engine: Node, no dependencies, runs headless on a schedule
└── app/       the config UI (AI Studio React app) — rebranded, kept for editing monitors
```

The engine is the watcher. The web app was the whole product before, which is why it never actually
notified anyone: it only ran while the tab was open, kept state in `localStorage`, and fetched every
page through **four public CORS proxies**.

## Why the rewrite

| Before | Now |
|---|---|
| Monitoring only while the browser tab is open | `node index.mjs watch` runs unattended (systemd / cron / container) |
| Every fetch relayed through `corsproxy.io`, allorigins, codetabs, thingproxy | direct `fetch` — the URL list leaves the machine only as the request itself |
| Products parsed by an LLM call per check | deterministic extraction: **JSON-LD → product meta → anchor heuristic**, with the winning strategy reported |
| "Notification" = Discord webhook from the page | Telegram message to your chat, with a per-change summary |
| State in `localStorage` | `state.json` (mode 600) |
| No tests | 14 unit tests + an end-to-end run against a live HTTP server |

## Use it

```sh
cd watcher
cp ../.env.example .env        # bot token + chat id
npm test                       # 14 checks
node index.mjs add https://shop.example/collection "Example Shop" 30
node index.mjs check           # one pass; first run records a baseline
node index.mjs watch           # keep running
node index.mjs list            # what is tracked and when it was last checked
node index.mjs test-notify     # confirm delivery
```

First run per monitor is a **baseline**: it stores what is there and stays quiet. Changes are reported
from the second run on — no "12 new products" spam on setup.

Message shape:

```
Example Shop
🆕 1 new
  + Steam Deck Dock — 89,00 €
💸 1 price change(s)
  ↓ Steam Deck: 549,00 € → 499,00 €
```

## Extraction order

1. **JSON-LD** (`schema.org/Product`, `ItemList`, `Offer` incl. `priceSpecification`) — what real shops
   publish for search engines. Most reliable.
2. **Product meta** (`og:title` + `product:price:amount`) — single-product pages.
3. **Anchor heuristic** — any link whose text carries a price; conservative, and it says so.

`node index.mjs check` prints which strategy won (`via json-ld` / `meta` / `anchor`). If a monitor
starts reporting `via anchor` where it used to be `json-ld`, the page changed — visible instead of silent.

## Notifications

Telegram, using the same bot as Madame Haze (`SITESENTRY_BOT_TOKEN`, `SITESENTRY_CHAT_ID`). Anything
that can POST works too — the call is a single `sendMessage`.

## The app

```sh
cd app && npm install && npm run dev     # needs GEMINI_API_KEY in .env.local
```

Rebranded from "SiteSentry AI" to **SiteSentry**. It remains useful for editing monitors and for the
AI-assisted "what changed" view, but the watcher does not depend on it.

## Limits, stated plainly

- JavaScript-rendered shops (client-side product grids) return no products to a plain fetch — the
  watcher will say `no products found (strategy: none)` rather than pretend.
- Bot-protected pages (Cloudflare challenges) will fail the same way.
- No per-item stock/availability tracking yet; only name and price.
