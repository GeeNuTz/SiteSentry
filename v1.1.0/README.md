# SiteSentry 0.2.0

Standalone watcher: the same engine the Telegram bot runs, with no bot.

```sh
cd ../watcher
node cli.mjs add https://shop.example/collection "Example" 300
node cli.mjs check
```

State: `watcher/data/sites.json`. Dashboard (the `app/` folder) is not yet wired to this engine.
