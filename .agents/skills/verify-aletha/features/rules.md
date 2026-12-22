---
covers:
  - "packages/cli/src/rules/**"
last_verified: 2026-12-22
status: verified
---

# rules

## Sub-features

- `aletha rules --out <file> [--root <dir>] [--ast-grep <path>]` runs Aletha's own rules for
  languages other than JavaScript (`packages/cli/src/rules/ast-grep/`: Python, Java, Rust, PHP and Go) over the root
  with `ast-grep scan -c <rules dir>/sgconfig.yml --format sarif <ignore and glob options> .`, the
  root (default: the working directory) as the scan's working directory, so the log's paths are
  relative to it. On exit 0 with a log `parseSarifResults` reads it writes the log to `--out`
  (relative to the working directory, its folder created) and prints
  `rules: <n> finding(s) in <m> file(s): <file>`.
- The log is what `aletha ratchet update|check --sarif <file>` judges: rule ids read
  `ast-grep/<language>/<rule>`, and `ast-grep/suppression` for each `ast-grep-ignore`.
- Java (`rules/java/`, `.java` files): `java/no-comments` (every `//` and `/* */` comment,
  Javadoc, `//noinspection` and `// @formatter:off` included), `java/no-imperative-timers`
  (`Thread.sleep(…)`, `TimeUnit.<UNIT>.sleep(…)`, also through `import static`),
  `java/no-flake-workarounds/skipped` (`@Disabled`, `@Ignore`) and
  `java/no-flake-workarounds/retried` (`@RetryingTest`, `@RepeatedIfExceptionsTest`); a
  `// ast-grep-ignore` in a `.java` file is counted as `ast-grep/suppression`.
- Rust (`rules/rust/`, files `.rs`): `rust/no-comments` (every line, block and doc comment but
  a `// SAFETY:` line comment and the line comments after it up to a statement whose expression
  or value is an `unsafe` block, or up to an `unsafe impl`), `rust/no-imperative-timers`
  (`std::thread::sleep`, `thread::sleep`, `tokio::time::sleep`, `std::thread::sleep_ms` and a
  `sleep` the file imports from either, aliases included; `tokio::time::timeout` passes),
  `rust/no-flake-workarounds` (`#[ignore]`, `#[ignore = "…"]` and
  `#[cfg_attr(<condition>, ignore)]` whose condition is `test`, `all()`, `any(test)` or
  `all(test)`; any other condition passes), `rust/no-clippy-bypass` (#995: a `cfg` or `cfg_attr`
  attribute, outer or inner, with `clippy` inside a `not(…)` at any depth, a `cfg_attr` whose
  condition names `clippy` and which applies `cfg` or `path`, and
  `clippy::cognitive_complexity = "…"` or its old name `cyclomatic_complexity`, also inside
  `cfg_attr`; `#[cfg(clippy)]`, a string that mentions it and the macro `cfg!(…)` pass; `r#` names and comments in between change nothing). A
  `// ast-grep-ignore` counts as
  `ast-grep/suppression` as in Python.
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
- Pin: without `--ast-grep` it runs the `npx` next to the running Node
  (`dirname(process.execPath)`), never one from `PATH`:
  `npx --yes --prefix <rules dir> --package=@ast-grep/cli@0.51.3 ast-grep scan …`, the version of
  the workspace's `@ast-grep/cli`. `--prefix` keeps npx from running an `@ast-grep/cli` out of the
  scanned repository's `node_modules` and from reading its `.npmrc`. No `npx` there: exit 1,
  `rules: cannot run <node folder>/npx: … ENOENT. Fix: install npm next to the Node in <node folder>, or pass --ast-grep <path> to an ast-grep executable`,
  and the `npx` on `PATH` does not run. Windows (`npx.cmd`) is not handled.
- The child gets no `npm_config_*` variables (any case), and its `PATH` starts with the running
  Node's folder, so the `#!/usr/bin/env node` of `npx` and of ast-grep's launcher finds that Node,
  not a repository-planted one under `npm run`. What it still depends on: the user's `~/.npmrc`
  and global npm config (registry, proxy) for the download.
- The rules come only from Aletha's package: the config is passed by its absolute path, so a
  `sgconfig.yml` in the root is not read; `--ast-grep` is made absolute against the working
  directory, not the root; nothing runs through a shell.
- Refusals, exit 1, nothing written: ast-grep exits non-zero (`rules: ast-grep exited <code>` and
  its stderr); it cannot start (`rules: cannot run <path>: …`); its stdout is no SARIF the ratchet
  reads (`rules: ast-grep wrote no SARIF the ratchet reads:` and the reader's lines); `--root` is
  no folder; the build carries no `ast-grep/sgconfig.yml` next to the module, as the bundle in
  `tools/vendor/` (`rules: no rules at <dir>: this build of aletha does not carry them; …`).
- PHP (#816): `ast-grep/php/no-comments` (every comment except a `#!` line before `<?php` and a
  docblock of PHPStan type tags only), `ast-grep/php/no-imperative-timers` (`sleep`, `usleep`,
  `time_nanosleep`, `time_sleep_until`) and `ast-grep/php/no-flake-workarounds` (`markTestSkipped`
  and `markTestIncomplete` on `$this`, `self`, `static` or `parent` outside an `if`), over `.php`
  files; suppressions in `.php` files are counted as well. All three skip the root's `vendor/`
  (rule `ignores: ["vendor/**"]`, #847: `composer install` fills it with the packages' own code),
  which `fixtures/rules/php/vendor/` shows; a `vendor/` below the root is the repository's own
  code and is scanned (`src/vendor/` there). On a root whose `composer.json` requires
  `symfony/framework-bundle` the PHP below `var/` and `config/reference.php` are skipped too, for
  suppressions as well (#1234: Symfony writes them on the first request). What each rule reports and misses:
  `docs/architecture/stack-packs.md`, "Rules per language".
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
`timers.py: ast-grep/python/no-imperative-timers 6 > 5 allowed`. In the second, after
`time.sleep(1)  # ast-grep-ignore` is appended, `rules` reports 19 findings and `ratchet check`
exits 1 with `timers.py: ast-grep/suppression 1 > 0 allowed`.

The same on two copies of `fixtures/rules/java/`: 14 findings in 4 files, the baseline counts
`ast-grep/java/no-imperative-timers` in `Timers.java`; a class with `Thread.sleep(1);` appended
gives `Timers.java: ast-grep/java/no-imperative-timers 6 > 5 allowed`, and one with
`Thread.sleep(1); // ast-grep-ignore` gives 15 findings and
`Timers.java: ast-grep/suppression 1 > 0 allowed`.

The same on two copies of `fixtures/rules/rust/`: 14 findings in 4 files, the baseline counts
`ast-grep/rust/no-imperative-timers` in `timers.rs`; a function with `thread::sleep(…);` appended
gives `timers.rs: ast-grep/rust/no-imperative-timers 6 > 5 allowed`, and one with
`thread::sleep(…); // ast-grep-ignore` gives 15 findings and
`timers.rs: ast-grep/suppression 1 > 0 allowed`.

The same on two copies of `fixtures/rules/php/`: 15 findings in 4 files, none from its `vendor/`
and three from `src/vendor/Own.php`, the baseline counts `ast-grep/php/no-imperative-timers` in
`timers.php`; `sleep(1);` appended gives
`timers.php: ast-grep/php/no-imperative-timers 6 > 5 allowed`, and `sleep(1); // ast-grep-ignore`
gives 16 findings and `timers.php: ast-grep/suppression 1 > 0 allowed`.

The same on two copies of `fixtures/rules/go/`: 12 findings in 3 files, the baseline counts
`ast-grep/go/no-imperative-timers` in `timers.go`; `func waitMore() { time.Sleep(time.Second) }`
appended gives `timers.go: ast-grep/go/no-imperative-timers 4 > 3 allowed`, and
`func waitHidden() { time.Sleep(1) } // ast-grep-ignore` gives 13 findings and
`timers.go: ast-grep/suppression 1 > 0 allowed`.

On a third copy of the Python fixture, `--ast-grep` pointing at a script that exits 2 gives exit 1,
its stderr, and no `--out` file.

## Gotchas

- The default `npx` line needs the network on the first run and Node 24; the driver and the tests
  never take it. The test runs the CLI with a preload that points `process.execPath` at a folder
  holding a fake `npx`, with a second fake `npx` first on `PATH` that must not run.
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
- The fix of each rule here is also in the work packets of `ratchet packets`: `ownRuleFixes`
  (`packages/cli/src/rules/fixes.ts`) reads it from the rule files (#1231).
