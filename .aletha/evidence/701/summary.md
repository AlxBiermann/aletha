## Summary

Ticket #701 asked that the level-1 signal `ratchet-baseline` ("presets in baseline mode") stop
requiring an ESLint config. Until now a repository whose ratchet reads only SARIF never reached
level 1, and a gate row that ran `ratchet check` without any report counted. Now
`aletha level` counts a gate row that runs `ratchet check` with `--eslint-json` or `--sarif` in the
same command. The root `eslint.config.ratchet.*` is needed only when the row reads `--eslint-json`.

## Changes

- `ratchet-baseline` is 1 for a row whose `ratchet check` reads only `--sarif` (also
  `--sarif=<file>` and several files), with no `eslint.config.ratchet.*` in the root.
- A row that reads `--eslint-json` still needs a root `eslint.config.ratchet.js`, `.mjs` or `.cjs`.
  The rows `aletha init` writes still count.
- A row whose `ratchet check` reads neither flag no longer counts. A flag before `ratchet check`,
  after `;`, `&&`, `||` or `|`, only in `fix`, without a value (`--sarif` alone, `--sarif=`), or a
  longer word such as `--sarif-out` does not
  count either.
- The detail names the check and its inputs (`… runs ratchet check with --sarif`). At 0 it names
  the first reason: the baseline, the gate config, no `ratchet check` row, a row with no input, or a
  row reading `--eslint-json` without the config.
- The "not shown" line for `ratchet-baseline` now also says that the value does not show which
  tool writes the SARIF file, or that a linter in the row produces the named report.
- `docs/architecture/level-signals.md`, the `level` feature map and its driver describe and drive
  the new SARIF case and the ESLint-without-config case.

## After merge

none

## Risks and deviations

- `ratchet check` directly followed by `;`, `&` or `|` (no blank) now counts as holding
  `ratchet check`. Before, a blank or the line end had to follow. This keeps rows like
  `aletha ratchet check; echo --sarif x` from reporting "no ratchet check row" instead of
  "no input".
- The flag is matched in the text. No shell is parsed, so quoting is not honoured.

## Untested until merge

none
