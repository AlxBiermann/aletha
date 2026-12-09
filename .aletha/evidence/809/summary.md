## Summary

The ticket asked for a command that runs Aletha's own rules for languages other than JavaScript
(ast-grep, Python so far) over a repository and writes a SARIF log that `aletha ratchet --sarif`
judges. `aletha rules --out <file>` now does that: it runs the pinned `@ast-grep/cli@0.51.3`
through `npx` (or the executable `--ast-grep` names) and writes the log only once the ratchet's
reader accepts it. Nothing in the scanned repository can swap the rules or the ast-grep program.

## Changes

- New command `aletha rules --out <file> [--root <dir>] [--ast-grep <path>]`: prints
  `rules: <n> finding(s) in <m> file(s): <file>` and exits 0; the log's paths are relative to the
  root.
- Without `--ast-grep` it runs
  `npx --yes --prefix <rules dir> --package=@ast-grep/cli@0.51.3 ast-grep scan -c <rules dir>/sgconfig.yml --format sarif .`;
  a test holds `0.51.3` equal to the workspace's `@ast-grep/cli`.
- Exit 1 and no file when ast-grep exits non-zero (its stderr is shown), cannot start, or writes
  no SARIF the ratchet reads; when `--root` is no folder; and when the build carries no rules (the
  bundle in `tools/vendor/`).
- The rules' config goes by its absolute path, so a `sgconfig.yml` in the scanned repository is
  not read; `--ast-grep` is resolved against the working directory, not the root; nothing runs
  through a shell.
- New feature map `rules` with its driver: on the Python fixture, a second `time.sleep(1)` makes
  `aletha ratchet check --sarif` fail naming `timers.py` and
  `ast-grep/python/no-imperative-timers`.
- `docs/architecture/stack-packs.md` describes the command, the pin and the `npx` line.

## After merge

none

## Risks and deviations

- Criterion P4 and the Goal's "Pin" line changed openly: the `npx` line gains
  `--prefix <rules dir>`. Without it, `npx --package=@ast-grep/cli@0.51.3` runs a matching
  `@ast-grep/cli` from the scanned repository's `node_modules` (measured: a planted bin ran) and
  reads the repository's `.npmrc`; with it neither happens (measured with `npm config get registry`).
  A registry set only in a repository's `.npmrc` is therefore not used for the download; the
  user's own `~/.npmrc` still is.
- The default `npx` line is not run in tests or the driver (it needs the network); the test runs it
  against a fake `npx` first on `PATH` and checks the exact arguments and working directory.
- The command spawns `npx` without a shell, which works on macOS and Linux; Windows (`npx.cmd`) is
  not handled.

## Untested until merge

The npm package does not ship `ast-grep/` next to `aletha.mjs` yet (the packaging ticket does), so
`aletha rules` from an installed package is untested.
