## What changed

<!-- one paragraph, imperative mood -->

## Why

<!-- the problem this solves; link the issue if there is one -->

## Checks

- [ ] `powershell -File .\install-spicetify.ps1` runs on a clean Windows x64 machine
- [ ] Store-build and sign-in guards still trigger
- [ ] `extensions/VERSIONS.txt` matches the bundled files
- [ ] CHANGELOG entry added under the current version
- [ ] No personal paths, names or tokens in the diff

## Commit convention

`<type>(<scope>): <description>` — feat, fix, docs, style, refactor, perf, test, chore.
