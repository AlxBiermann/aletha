# Trellis feature map

The feature map lists what the `trellis` CLI does from a user's point of view, which source files
implement each feature, and how to drive it with the `verify-trellis` skill. One file per feature;
the file name (without `.md`) is the feature id, the name of its driver `../drivers/<id>.mjs` and
the `scripts/drive.mjs` subcommand that runs it. `drive.mjs doctor` reports a map without a
driver and a driver without a map.

## File format

Frontmatter:

- `covers`: non-empty list of repo-relative globs of the source files that implement the feature.
  A change to a covered file means the feature must be driven again and its map file updated.
- `last_verified`: ISO date (`YYYY-MM-DD`) of the last successful drive.
- `status`: `verified` (driven end to end on `last_verified`), `draft` (not yet driven), or
  `stale` (covered files changed since).

Body: exactly these H2 sections, in this order, none empty:

1. `Sub-features`: the behaviors the feature has, one bullet each.
2. `How to get to it (user POV)`: the command a user types and what they see.
3. `Driving it with the CLI harness`: the `drive.mjs` command, the fixtures it uses, and what it
   asserts.
4. `Gotchas`: what surprised the last person who drove it.

No placeholders: no `TODO`, no `TBD`, no angle-bracket markers, no empty sections.

## Features

| Feature                                                     | Command                                                                                                                                     | Status   |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| [correct](./correct.md)                                     | `trellis correct add\|collect\|report`                                                                                                      | verified |
| [correct-fetch](./correct-fetch.md)                         | `trellis correct fetch [--repo <owner/name>] --since <date> [--out <file>] [--api-url <url>]`                                               | verified |
| [correct-propose](./correct-propose.md)                     | `trellis correct propose <file> [--file <queue>]`                                                                                           | verified |
| [depcruise-electron-preset](./depcruise-electron-preset.md) | `depcruise --config fixtures/depcruise-electron/app.config.mjs <dir>` (`@trellis/core`, `electronBoundaries`)                               | verified |
| [drive-web](./drive-web.md)                                 | `trellis drive web open\|click\|type\|fill\|press\|snapshot\|screenshot\|console\|close`, `video start\|chapter\|stop`, `trace start\|stop` | verified |
| [eslint-electron-preset](./eslint-electron-preset.md)       | `eslint --config fixtures/eslint-plugin/electron-preset.config.mjs <file>` (`@trellis/eslint-plugin`, `configs.electron`)                   | verified |
| [eslint-node-preset](./eslint-node-preset.md)               | `eslint --config fixtures/eslint-plugin/node-preset.config.mjs <file>` (`@trellis/eslint-plugin`, `configs.node`)                           | verified |
| [eslint-plugin-bundle](./eslint-plugin-bundle.md)           | `eslint --config fixtures/eslint-plugin-bundle/node-preset.config.mjs <file>` (`tools/vendor/eslint-plugin.mjs` from `pnpm promote`)        | verified |
| [eslint-react-preset](./eslint-react-preset.md)             | `eslint --config fixtures/eslint-plugin/react-preset.config.mjs <file>` (`@trellis/eslint-plugin`, `configs.react`)                         | verified |
| [evidence](./evidence.md)                                   | `trellis evidence run\|rerun\|summary\|artifacts\|page`                                                                                     | verified |
| [gate-codeowners](./gate-codeowners.md)                     | `trellis gate codeowners [--check <file>]`                                                                                                  | verified |
| [gate-protected-paths](./gate-protected-paths.md)           | `trellis gate protected-paths --files-from <file>`                                                                                          | verified |
| [gate-run](./gate-run.md)                                   | `trellis gate run [--config <path>] [--only a,b]`                                                                                           | verified |
| [hook-stop](./hook-stop.md)                                 | `trellis hook stop --harness claude\|omp\|cursor\|codex [--config <path>] [--base <ref>]`                                                   | verified |
| [map-drift](./map-drift.md)                                 | `trellis map drift --base origin/main`                                                                                                      | verified |
| [map-lint](./map-lint.md)                                   | `trellis map lint`                                                                                                                          | verified |
| [metrics-changes](./metrics-changes.md)                     | `trellis metrics changes [--ref <ref>] [--format text\|csv]`                                                                                | verified |
| [metrics-fetch](./metrics-fetch.md)                         | `trellis metrics fetch [--repo <owner/name>] --since <date> [--out <file>] [--api-url <url>]` (GitHub API; token from the environment)      | verified |
| [metrics-summary](./metrics-summary.md)                     | `trellis metrics summary [--ref <ref>] [--until <date>] [--window <days>] [--days <n>] [--min-sample <n>] [--format text\|csv\|json]`       | verified |
| [policy-check](./policy-check.md)                           | `trellis policy check`                                                                                                                      | verified |
| [ratchet](./ratchet.md)                                     | `trellis ratchet check\|update --eslint-json <file>`                                                                                        | verified |
| [reference-electron](./reference-electron.md)               | `pnpm --dir fixtures/reference/electron run smoke`: the Electron app checked over CDP                                                       | verified |
| [reference-next](./reference-next.md)                       | `trellis drive web` against `next start` of a production build of `fixtures/reference/next`, plus its route handler                         | verified |
| [reference-vite-react](./reference-vite-react.md)           | `trellis drive web` against a production build of `fixtures/reference/vite-react`                                                           | verified |
