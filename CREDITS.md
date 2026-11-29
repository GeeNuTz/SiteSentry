# Credits

## Third-party components

| Component | What it provides | Source | Licence |
|---|---|---|---|
| Google AI Studio | the original app scaffold (`app/`) | <https://aistudio.google.com> | — |
| React / Vite | the config UI runtime | <https://react.dev> · <https://vitejs.dev> | MIT |
| Gemini API | optional AI assistance inside the app | <https://ai.google.dev> | Google terms |
| Telegram Bot API | notification delivery | <https://core.telegram.org/bots/api> | — |
| zod, lucide-react | validation and icons in the app | npm | MIT / ISC |

The watcher itself has **no runtime dependencies** — only Node's standard library and `fetch`.

## Thanks

To the schema.org project for JSON-LD, which is the reason a monitor can read a shop page without
screen-scraping guesswork, and to the shops that publish structured product data at all.

Earlier versions of this app relayed fetches through `corsproxy.io`, `allorigins`, `codetabs` and
`thingproxy`; those services are removed from the code, but they carried the project while it was a
prototype.
