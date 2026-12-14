> **What this is.** SiteSentry is the shop-watching engine of the **Madame Haze** Telegram bot
> (`GeeNuTz/madame-haze`), packaged to run on its own: no bot, no Telegram account required.
> Since 1.6 the engine in `watcher/lib/` is **byte-for-byte the same** as `bot/lib/` in the bot. A fix in one
> is copied to the other, never written twice.

# 📦 SiteSentry

> Watches shop pages for new products, sizes, stock and prices, and tells you on Telegram. It reads a
> shop's own category menu, so adding a shop means ticking categories in a tree, not pasting URLs.

## 🚀 What it does

- **Category tree from the shop itself.** It reads the shop's menu, Shopify's `collections.json` or
  WooCommerce's category API, at any depth.
- **Names that read the same for every shop and language.** Categories are named `GV Flower Δ-9 (fleurs)`,
  `LG Hash THCA (résines)` or `HA Oils (Öle)`, each with a short command like `/gvflt`. The dictionary in
  `lib/catalog/taxonomy.json` covers English, French and German.
- **No duplicate alerts.** A ticked category covers everything under it, so a product is watched once.
- **Alerts people care about:**
  - new products
  - ✅ back in stock
  - ⛔ out of stock (including products the shop stopped listing)
  - one size sold out, with the sizes still available
  - 🔻 "only 1 left"
  - price up or down
- **Product details:** grade (AAA … AAAA+++, Top Shelf), Small Bud, Infused or Natural, CBD/Δ-9/THCA/HHC,
  every size with its price, and €/g.
- **Polite to shops:**
  - Shopify JSON and the WooCommerce API first, so there are few requests.
  - Each shop gets a cooldown that grows when it returns 429.
  - Checks run one at a time, and the first round after a restart is spread out.
  - A sudden half-empty page is checked again before anything is reported.
- **Safe with your data:**
  - Writes are atomic, and the last good copy is kept as `.bak`.
  - A damaged file is never replaced by an empty list.
  - Alerts that fail to send are queued and retried.

## ⚙️ Run it

```bash
cd watcher
npm test                      # 40 checks, no dependencies to install
node serve.mjs --open         # dashboard + watcher: http://127.0.0.1:8789
```

Double-click `start.sh` (Linux) or `start.bat` (Windows) to do the same thing. Telegram alerts are **optional**: SiteSentry runs fine without a bot. To get them, open **Settings** at the bottom of the
dashboard, paste a bot token and a chat id, and press **Send a test**. Or set two variables:

```bash
export SITESENTRY_BOT_TOKEN=123456:ABC…   SITESENTRY_CHAT_ID=123456789
node cli.mjs test-notify
```

### Command line

| Command | What it does |
| :--- | :--- |
| `node cli.mjs tree <shop url> [--prefix GV]` | the shop's categories as a tree, with names and shortcuts |
| `node cli.mjs add <url> [name] [minutes] [--shortcut gvflt]` | track one page (first check is a quiet baseline) |
| `node cli.mjs list` | what is tracked, item counts, sizes read, errors |
| `node cli.mjs check [--id x] [--refresh]` | check now (`--refresh` re-reads every product page for sizes) |
| `node cli.mjs watch` | keep checking without the dashboard |
| `node cli.mjs test-notify` | send a Telegram test message |

## 🖥 Dashboard

- **Add a shop:** paste the address and press **Scan the shop**. Tick categories, then press **Track ticked**.
  You can change the shop's short code (`GV`) before tracking.
- **Each tracked page shows:**
  - the items it found, with their sizes, prices and "N left"
  - the last change
  - when it was checked, and when the next check is
- **Each tracked page has buttons:** check, sizes, pause/resume, interval and remove.
- **It updates itself** every 30 seconds while the page is open.
- **It's protected against other web pages:**
  - JSON-only writes and an Origin check.
  - Host checks against DNS rebinding.
  - LAN, `localhost`, `*.local` and Tailscale addresses are allowed.
  - For anything else, set `SITESENTRY_ALLOWED_HOSTS`.
  - When you open it to your network, set `SITESENTRY_TOKEN` and open `/?token=…` once in each browser.

### Settings

The **Settings** panel at the bottom of the dashboard has:

- **Site logins**: for shops behind a login (ggas.shop). Save the login once and **Scan** uses it by itself when its
  login page is on the shop. Every page tracked from that scan is checked logged in.
- **Telegram alerts**, optional: a bot token from @BotFather and a chat, with **Send a test**. They're saved in
  `config.json` in the data folder, readable by your user only. SiteSentry needs no bot; without one, changes
  only show in the dashboard.
- **Updates**: checks GitHub Releases for a newer version.
- **Data folder**: where it's stored.

## 🧩 Desktop app

`desktop/` wraps the same dashboard in a window. It stores data in your user profile, not inside the app.

```bash
cd desktop && npm install && npm start      # or: npm run dist  → AppImage / .exe / .dmg
```

## Configuration

Every variable is listed in [`.env.example`](.env.example). These are the ones you're most likely to change:

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `SITESENTRY_BOT_TOKEN`, `SITESENTRY_CHAT_ID` | — | optional Telegram alerts (`BOT_TOKEN`, `CHAT_ID` also accepted). Easier: **Settings** at the bottom of the dashboard. The environment wins over the panel. |
| `SITESENTRY_REPO` | `GeeNuTz/SiteSentry` | where Settings → Updates looks for new releases |
| `SITESENTRY_HOST` / `SITESENTRY_PORT` | `127.0.0.1` / `8789` | dashboard address |
| `SITESENTRY_TOKEN` | — | dashboard token |
| `SITESENTRY_DATA` | `watcher/data` | where sites, cooldowns, the alert queue and logins live |
| `SITES_LOW_STOCK` | `3` | "only N left" threshold |
| `SITE_DOH` | — | `1` = DNS-over-HTTPS fallback when a VPN breaks shop DNS |

Shop logins (WooCommerce members-only shops) go in `watcher/.auth.json`, chmod 600, never committed:

```json
{ "myshop": { "username": "…", "password": "…", "loginUrl": "https://shop.example/my-account/" } }
```

## How it reads a page

1. **WooCommerce category page:** the Store API gives products, stock, every size with its price, and "N left".
2. **Shopify collection:** `products.json` gives products, every size with its price, and stock.
3. **Anything else:** the HTML. It tries JSON-LD, then WooCommerce cards, theme cards, meta tags, and finally
   links with prices. Sizes come from product pages, a few at a time.

## Limits

- Shops that build their product grid with JavaScript return nothing to a plain fetch. The dashboard says
  `no products found` rather than guessing.
- Cloudflare challenge pages get the same result, and that host goes on a 6-hour cooldown.
- **"Only N left" is exact on WooCommerce.** Elsewhere it's read from product pages when they show it.
  Shopify's JSON doesn't include quantities.

## License

MIT, see [`LICENSE`](LICENSE). Every release is in [`CHANGELOG.md`](CHANGELOG.md).
