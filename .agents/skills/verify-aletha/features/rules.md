---
covers:
  - "packages/cli/src/rules/**"
last_verified: 2026-12-09
status: verified
---

# rules

## Sub-features

- `aletha rules --out <file> [--root <dir>] [--ast-grep <path>]` runs Aletha's own rules for
  languages other than JavaScript (`packages/cli/src/rules/ast-grep/`, Python so far) over the root
  with `ast-grep scan -c <rules dir>/sgconfig.yml --format sarif .`, the root (default: the working
  directory) as the scan's working directory, so the log's paths are relative to it. On exit 0
  with a log `parseSarifResults` reads it writes the log to `--out` (relative to the working
  directory, its folder created) and prints `rules: <n> finding(s) in <m> file(s): <file>`.
- The log is what `aletha ratchet update|check --sarif <file>` judges: rule ids read
  `ast-grep/<language>/<rule>`.
- Pin: without `--ast-grep` it runs
  `npx --yes --prefix <rules dir> --package=@ast-grep/cli@0.51.3 ast-grep scan …`, the version of
  the workspace's `@ast-grep/cli`. `--prefix` keeps npx from running an `@ast-grep/cli` out of the
  scanned repository's `node_modules` and from reading its `.npmrc`.
- No repository file takes part in choosing the rules or the program: the config is passed by its
  absolute path, so a `sgconfig.yml` in the root is not read; `--ast-grep` is made absolute against
  the working directory, not the root; nothing runs through a shell.
- Refusals, exit 1, nothing written: ast-grep exits non-zero (`rules: ast-grep exited <code>` and
  its stderr); it cannot start (`rules: cannot run <path>: …`); its stdout is no SARIF the ratchet
  reads (`rules: ast-grep wrote no SARIF the ratchet reads:` and the reader's lines); `--root` is
  no folder; the build carries no `ast-grep/sgconfig.yml` next to the module, as the bundle in
  `tools/vendor/` (`rules: no rules at <dir>: this build of aletha does not carry them; …`).

## How to get to it (user POV)

In a repository with Python files:

    aletha rules --out .aletha/rules.sarif
    aletha ratchet check --sarif .aletha/rules.sarif

The first prints `rules: 18 finding(s) in 4 file(s): .aletha/rules.sarif` on the Python fixture;
the second judges the findings against the baseline like any linter's SARIF log.

## Driving it with the CLI harness

    node .agents/skills/verify-aletha/scripts/drive.mjs rules

On a temp copy of `fixtures/rules/python/`, with the workspace's `node_modules/.bin/ast-grep` as
`--ast-grep` (nothing is downloaded): `rules --out rules.sarif` exits 0 over 4 files;
`ratchet update --init --sarif rules.sarif` writes a baseline that counts
`ast-grep/python/no-imperative-timers` in `timers.py`; after `time.sleep(1)` is appended to
`timers.py`, `rules` again and `ratchet check --sarif rules.sarif` exits 1 with
`timers.py: ast-grep/python/no-imperative-timers 6 > 5 allowed`; `--ast-grep` pointing at a script
that exits 2 gives exit 1, its stderr, and no `--out` file.

## Gotchas

- The default `npx` line needs the network on the first run and Node 24; the driver and the tests
  never take it. The tests check the line with a fake `npx` first on `PATH`.
- Without `--prefix`, `npx --package=@ast-grep/cli@0.51.3` runs a matching package from the
  working directory's `node_modules`, a file the scanned repository could plant.
- `--out` is relative to the working directory, `--root` names only the scanned folder: from the
  repository root both read the same.
