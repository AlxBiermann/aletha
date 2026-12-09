---
covers:
  - "packages/cli/src/rules/**"
last_verified: 2026-12-09
status: verified
---

# rules

## Sub-features

- `aletha rules --out <file> [--root <dir>] [--ast-grep <path>]` runs Aletha's own rules for
  languages other than JavaScript (`packages/cli/src/rules/ast-grep/`, Python and Go) over the root
  with `ast-grep scan -c <rules dir>/sgconfig.yml --format sarif <ignore and glob options> .`, the
  root (default: the working directory) as the scan's working directory, so the log's paths are
  relative to it. On exit 0 with a log `parseSarifResults` reads it writes the log to `--out`
  (relative to the working directory, its folder created) and prints
  `rules: <n> finding(s) in <m> file(s): <file>`.
- The log is what `aletha ratchet update|check --sarif <file>` judges: rule ids read
  `ast-grep/<language>/<rule>`, and `ast-grep/suppression` for each `ast-grep-ignore`.
- Files: no ignore file hides one (`--no-ignore vcs|dot|exclude|global|parent`: no `.gitignore`,
  `.ignore` or `.git/info/exclude` line, which no policy protects), hidden folders are scanned
  (`--no-ignore hidden`), and `--globs` skip the folders the ruff preset skips: environments,
  caches and dependency folders (`node_modules`, `.venv`, `venv`, `site-packages`, …) at any depth,
  build output (`build`, `dist`, `out`, …) and `.aletha` at the root only.
- Suppressions: ast-grep obeys `ast-grep-ignore` comments with no switch to turn them off, so after
  the scan a text pass over the same files (the rules' languages' extensions, the same folders
  skipped) adds one result per `ast-grep-ignore` as rule `ast-grep/suppression`, message
  `` `ast-grep-ignore` hides findings from the ratchet. Fix: remove the suppression and fix the finding ``.
  A suppressed timer is still a new count.
- Pin: without `--ast-grep` it runs `npx` from `PATH`:
  `npx --yes --prefix <rules dir> --package=@ast-grep/cli@0.51.3 ast-grep scan …`, the version of
  the workspace's `@ast-grep/cli`. `--prefix` keeps npx from running an `@ast-grep/cli` out of the
  scanned repository's `node_modules` and from reading its `.npmrc`.
- The child gets no `npm_config_*` variables (any case). What it still depends on: `PATH`, so
  under `npm run` (or any `PATH` with `<repo>/node_modules/.bin` first) a repository-planted `npx`
  or `node` runs, as for every tool Aletha starts from `PATH` (#953 runs the `npx` next to the
  running Node); and the user's `~/.npmrc` and global npm config (registry, proxy) for the
  download.
- The rules come only from Aletha's package: the config is passed by its absolute path, so a
  `sgconfig.yml` in the root is not read; `--ast-grep` is made absolute against the working
  directory, not the root; nothing runs through a shell.
- Refusals, exit 1, nothing written: ast-grep exits non-zero (`rules: ast-grep exited <code>` and
  its stderr); it cannot start (`rules: cannot run <path>: …`); its stdout is no SARIF the ratchet
  reads (`rules: ast-grep wrote no SARIF the ratchet reads:` and the reader's lines); `--root` is
  no folder; the build carries no `ast-grep/sgconfig.yml` next to the module, as the bundle in
  `tools/vendor/` (`rules: no rules at <dir>: this build of aletha does not carry them; …`).
- Go (`rules/go/`, files `.go`): `ast-grep/go/no-comments` (every comment, `//nolint` included,
  except the toolchain directives in their shape: `//go:<known name>`, `//line <file>:<line>`,
  cgo's `//export <identifier>` and `// Code generated … DO NOT EDIT.` before the first
  non-comment text), `ast-grep/go/no-imperative-timers` (`time.Sleep`, also through
  `import t "time"` and `import . "time"`; `select` with `time.After` and `context.WithTimeout`
  pass) and `ast-grep/go/no-flake-workarounds` (`Skip`, `Skipf`, `SkipNow` in a function with a
  `*testing.T|B|F` or `testing.TB` parameter, also through `import tst "testing"`, unless inside
  an `if` whose condition is not `true`). All three skip every `vendor/` folder at any depth (rule
  `ignores: ["**/vendor/**"]`: `go mod vendor` writes one next to each module's `go.mod`); the
  suppression pass still reads `.go` files there. The Go fixture `fixtures/rules/go/` gives
  `rules: 12 finding(s) in 3 file(s)`, none from its `vendor/` or `module/vendor/`.

## How to get to it (user POV)

In a repository with Python files:

    aletha rules --out .aletha/rules.sarif
    aletha ratchet check --sarif .aletha/rules.sarif

The first prints `rules: 18 finding(s) in 4 file(s): .aletha/rules.sarif` on the Python fixture;
the second judges the findings against the baseline like any linter's SARIF log.

## Driving it with the CLI harness

    node .agents/skills/verify-aletha/scripts/drive.mjs rules

On two temp copies of `fixtures/rules/python/`, with the workspace's `node_modules/.bin/ast-grep`
as `--ast-grep` (nothing is downloaded): `rules --out rules.sarif` prints
`rules: 18 finding(s) in 4 file(s): rules.sarif`; `ratchet update --init --sarif rules.sarif`
writes a baseline that counts `ast-grep/python/no-imperative-timers` in `timers.py`. In the first
copy, after `time.sleep(1)` is appended to `timers.py`, `rules` again and
`ratchet check --sarif rules.sarif` exits 1 with
`timers.py: ast-grep/python/no-imperative-timers 6 > 5 allowed`; `--ast-grep` pointing at a script
that exits 2 gives exit 1, its stderr, and no `--out` file. In the second, after
`time.sleep(1)  # ast-grep-ignore` is appended, `rules` reports 19 findings and `ratchet check`
exits 1 with `timers.py: ast-grep/suppression 1 > 0 allowed`.

On a temp copy of `fixtures/rules/go/`: `rules` prints `rules: 12 finding(s) in 3 file(s)`, the
baseline counts `ast-grep/go/no-imperative-timers` in `timers.go`; after
`func waitMore() { time.Sleep(time.Second) }` is appended, `ratchet check` exits 1 with
`timers.go: ast-grep/go/no-imperative-timers 4 > 3 allowed`; after a `time.Sleep(1)` with a
trailing `// ast-grep-ignore` is appended, `rules` reports 14 findings and `ratchet check` exits 1
with `timers.go: ast-grep/suppression 1 > 0 allowed` as well.

## Gotchas

- The default `npx` line needs the network on the first run and Node 24; the driver and the tests
  never take it. The tests check the line with a fake `npx` first on `PATH`.
- Without `--prefix`, `npx --package=@ast-grep/cli@0.51.3` runs a matching package from the
  working directory's `node_modules`, a file the scanned repository could plant.
- A bare `# ast-grep-ignore` also hides the `python/no-comments` finding of its own line, so the
  suppression count is the only trace it leaves. A string holding the text counts too.
- A baseline taken with no suppression in the repository does not know `ast-grep/suppression`:
  `ratchet check` names it as a new rule next to the count.
- `--out` is relative to the working directory, `--root` names only the scanned folder: from the
  repository root both read the same.
- Go: the plain pattern `time.Sleep($$$)` matches nothing in ast-grep 0.51.3 (a Go snippet parses
  as no call without a function around it), so the Go rules match node kinds (`call_expression`,
  `selector_expression`) instead of code patterns.
