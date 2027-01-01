#!/usr/bin/env bash
# Double-click on Linux (or run from a file manager). Starts the dashboard and opens it.
set -e
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 20+ is required: https://nodejs.org"
  read -r -p "press enter to close"
  exit 1
fi
exec node watcher/serve.mjs --open
