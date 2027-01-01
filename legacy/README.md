# legacy/

Kept for reference, not maintained, not used by anything in `watcher/`.

- `app/` — the original React + Vite + Gemini "SiteSentry AI" browser app (v1.0). It stored monitors in
  `localStorage` and fetched shops through public CORS proxies, so every watched URL passed through a
  third party. Replaced by the dashboard in `watcher/serve.mjs` (1.5) and the shared engine (1.6).

The v1.0 headless watcher (`watcher/index.mjs`, `monitors.json`, `state.json`) and the per-version
folders (`v1.1.0/` … `v1.6.0/`) were removed in 1.6: they duplicated what git tags already record.
Older code is in the tags.
