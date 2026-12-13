# Legacy — kept for history, not used

| path | what it was | why it is here |
|---|---|---|
| `app/` | the original React + Gemini browser UI (open tab, Wake Lock, public CORS proxies) | the `watcher/` engine replaced it; kept so the history is readable |
| `index.mjs` | the first CLI, driven by `monitors.json` / `state.json` | superseded by `watcher/cli.mjs`, one source of truth for state |
| `monitors.example.json` | sample config for that first CLI | same |

Nothing in `watcher/` imports these files. Deleting the folder is safe once you are sure.
