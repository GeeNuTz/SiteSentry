# Contributing

1. Fork, branch from `main`, keep the change focused.
2. Commits follow [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/):
   `feat(installer): …`, `fix(checks): …`, `docs(readme): …`.
3. Every behaviour change gets an entry under the current version in `CHANGELOG.md`, using the five sections
   (Upgrades, Bug Fixes, Addons, Maintenance, Credits).
4. New facts used by the script go into `SOURCES.md` with type, source and what it is used for.
5. Bump `extensions/VERSIONS.txt` whenever a bundled extension changes.
6. Test on a clean Windows x64 machine with the desktop Spotify build before opening a PR.
