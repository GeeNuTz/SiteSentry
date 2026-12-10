# Security policy

## Supported versions

Only the latest release receives fixes.

## Reporting

Do not open a public issue for a security problem. Contact the maintainer privately through GitHub
(`@GeeNuTz`) with the version, the command you ran, and what happened.

## What this package does with your machine

- Downloads two installers from `raw.githubusercontent.com` (Spicetify CLI, Marketplace) and runs them.
- Copies `*.js` files into `%APPDATA%\spicetify\Extensions` and edits `config-xpui.ini`.
- Runs `spicetify backup apply`, which backs up and patches Spotify's own files.
- Installs nothing system-wide and needs no administrator rights.

Anything that claims otherwise is not this script.
