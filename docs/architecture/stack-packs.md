# Stack packs (G-4, G-6) and framework presets (G-7)

A stack pack brings one language to the gate Aletha builds for TypeScript: Python and Go (PRD
G-4), Java/Spring, Rust and PHP (G-6). A framework preset brings one more JavaScript framework to
G-1: Angular, Vue/Nuxt and SolidJS (G-7). The owner's decisions on #675 set the engine and the
packaging below; the tickets named here complete each part.

## The six parts of a stack pack

| Part                         | Where it lives on `main`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Ticket                                                                                                |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Detection                    | the build tool table `BUILD_TOOLS` in `packages/core/src/init-detect.ts:114-127` (its names in `BUILD_TOOL_NAMES`, line 88): `aletha init` recognises a root by the names of its entries alone                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | #678 done                                                                                             |
| Default protected paths      | `INITIAL_PROTECTED_PATHS` in `packages/core/src/init-policy.ts:11`: manifests, lockfiles, lint and compiler config of every ecosystem ([init-policy.md](init-policy.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | #676 done                                                                                             |
| Toolchain in the PR workflow | `packages/core/src/gate-workflow.ts`: the `Toolchain` interface from line 121 and one row per build tool in `TOOLCHAINS` from line 168, setup action pinned by SHA and an install that runs no code of the pull request ([gate-workflow.md](gate-workflow.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | #680 done                                                                                             |
| Lint preset in the ratchet   | the preset's linter writes SARIF; `parseSarifResults` in `packages/core/src/sarif.ts` reads it, `aletha ratchet check\|update --sarif <file…>` judges it. `aletha init` runs it as one entry of `sarifSteps` (`{ id, run, phase, admission }`, [init-gate.md](init-gate.md#sarif-steps)): `static` linters in the `ratchet` row, `exec` ones in `ratchet-exec`, its config under `.aletha/ratchet/`. Each build tool's preset is a row of `LINT_PRESET_ROWS` in `packages/core/src/lint-preset-rows.ts` ([init-gate.md](init-gate.md#lint-presets-of-the-build-tools)). Thresholds as in [ratchet.md](ratchet.md): `complexity` 10, `max-depth` 3, `max-params` 4, `max-lines-per-function` 60, `max-lines` 400, each mapped to the language linter's own rule | #677 done (SARIF input), #799 done (SARIF steps), #802 done (the table, Python); presets #684 to #687 |
| Aletha's own rules           | no comments, no flake workarounds, no imperative timers, written for ast-grep (next section)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | #682                                                                                                  |
| Reference fixture            | one repository per language with the preset active                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | #683 to #687                                                                                          |

Python (#683) and Go (#684) are G-4 and have the same six parts; Java/Spring (#685), Rust (#686)
and PHP (#687) are G-6.

| Stack  | Build tools                      | Lint preset                                                                                                                                                                                                                                                                                                                                                                                                                 | Gaps                                                                                                                                                                                                                     |
| ------ | -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Python | uv, Poetry, pip                  | ruff from the repository's environment with `.aletha/ratchet/ruff.toml`: `C901`, `PLR0913`, `PLR1702`, `PLR0915`; phase `static`; admission `pyproject.toml` and the lockfile                                                                                                                                                                                                                                               | `max-lines` 400 (no ruff rule); `max-lines-per-function` 60 counted as 60 statements                                                                                                                                     |
| Go     | Go modules (`go.mod`, `go.work`) | golangci-lint v2 pinned by the module's `tool` directive, run with `go run -mod=readonly` and `.aletha/ratchet/.golangci.yml` over the module's packages that `go list -deps ./...` reaches: its standard linters, `cyclop`, `funlen`, `revive` (`argument-limit`, `max-control-nesting`, `file-length-limit`), and `godox` and `nolintlint` counting suppression comments; phase `static`; admission `go.mod` and `go.sum` | the log names linters, not rules: revive's three thresholds share one count; `funlen` counts the lines between the braces; a `//nolint` that names `godox` hides itself, and an existing one widened or moved hides more |

## Engine for Aletha's own rules outside JS: ast-grep

- **Decision (owner, #675).** Aletha's own rules for a language other than JavaScript are
  [ast-grep](https://ast-grep.github.io/) rules: MIT licensed, one binary, rules in YAML, and no
  Python runtime in a repository that has none.
- **Layout (#808).** The rules sit next to the module that runs them (`aletha rules`,
  `packages/cli/src/rules/run.ts`): `packages/cli/src/rules/ast-grep/sgconfig.yml` holds `ruleDirs: [rules]` and
  `utilDirs: [utils]` and nothing else; ast-grep resolves both relative to the config file, so
  `ast-grep scan -c <that file> --format sarif .` works from any working directory. Each rule is
  `packages/cli/src/rules/ast-grep/rules/<language>/<rule>.yml`, each shared utility rule
  `packages/cli/src/rules/ast-grep/utils/<language>/<name>.yml` with the id `<language>/<name>`.
- **Ids.** `<language>/<rule>`, or `<language>/<rule>/<messageId>` for a rule whose ESLint
  counterpart has several messages: one YAML document per message, separated by `---` in the
  rule's file. Ids differ across languages, since ast-grep 0.51.3 refuses two rule files with the
  same `id`. In the ratchet they read `ast-grep/<id>`.
- **Severity `warning` on every rule.** `ast-grep scan` then exits 0 with findings (`error`
  exits 1; both write the log): the ratchet, not the scan's exit code, decides what is new.
- **Messages.** Each message keeps the contract of `packages/core/src/message-contract.ts`: it
  names the root-cause fix, `. Fix: <the fix>`, mirroring its ESLint counterpart in
  `packages/eslint-plugin/src/rules/` with the language's own fix. A YAML rule has no
  `meta.messages`: `packages/cli/src/rules/rules.test.ts` takes each message from the SARIF log
  of the fixture scan and holds it to `messageFindings`.
- **Rule tests.** `packages/cli/src/rules/rule-tests/<language>/<rule>-test.yml`, ast-grep's own
  format (`id`, `valid`, `invalid`), one per rule id, every pattern with a passing and a rejecting
  case; `ast-grep test -c packages/cli/src/rules/ast-grep/sgconfig.yml -t packages/cli/src/rules/rule-tests --skip-snapshot-tests`
  exits non-zero when a `valid` case is reported or an `invalid` one is not. They live outside
  `ast-grep/`, so the package ships only config and rules. `fixtures/rules/<language>/` holds
  files with the reported patterns and one with every allowed form, which the SARIF test scans.
- **Shared utilities.** An ast-grep utility rule takes no arguments, so the check that an
  identifier names a module's function (`time.sleep`, also through `import time as t`,
  `from time import sleep as s` or `from time import *`) is one file per module and name in
  `utils/<language>/`, one YAML document each (0.51.3 refuses several in a utility file); a regex
  alternation covers modules with the same meaning (`python/async-sleep`: `asyncio`, `trio`,
  `anyio`). Rules use them with `matches: <language>/<name>`. Metavariables bind across a rule
  and the utilities it matches, so `$ALIAS.sleep` and `import time as $ALIAS` must name the same
  identifier; each utility names its own (`$TIME_SLEEP_MODULE`), so two never collide.
- **SARIF without a conversion step.** The decision assumed ast-grep's JSON output would need
  converting. It does not: `ast-grep scan --format sarif` writes SARIF itself
  (<https://ast-grep.github.io/reference/cli/scan.html>), so its log reaches the ratchet through
  `--sarif` like any other linter's. Measured with the pinned 0.51.3 (#808): the log passes
  `parseSarifResults`; `runs[0].tool.driver.name` is `ast-grep`, so a finding's rule reads
  `ast-grep/<id>`; every result has `ruleId`, a `uri` that is the path as given (relative for
  `.`) and `region.startLine`; a clean scan writes `"results": []`; there are no `invocations`.
- **Command (#809).** `aletha rules --out <file> [--root <dir>] [--ast-grep <path>]` runs
  `<ast-grep> scan -c <rules dir>/sgconfig.yml --format sarif <file options> .` with the root
  (default `.`) as working directory, so the log's URIs are relative to it, as `--sarif` expects.
  `<rules dir>` is `join(import.meta.dirname, "ast-grep")` of `run.ts`:
  `packages/cli/src/rules/ast-grep/` in the sources, `ast-grep/` next to `aletha.mjs` in the npm
  package; the bundle in `tools/vendor/` carries none, and the command refuses there. The log is
  written to `--out` only after `parseSarifResults` read it; a non-zero exit of ast-grep, or a
  stdout the reader refuses, is exit 1 with nothing written. Then
  `aletha ratchet check|update --sarif <file>` judges it.
- **Files: no ignore file is read.** ast-grep would skip what the root's `.gitignore`, `.ignore`,
  `.git/info/exclude`, a parent's or the global ignore file lists, and hidden folders; none of
  these is protected, so one line would hide a tracked file from the ratchet (measured: each hid a
  tracked `.py`). The file options are `--no-ignore` `vcs`, `dot`, `exclude`, `global`, `parent`
  and `hidden`, then one `--globs '!<folder>'` per folder of `ANY_DEPTH_FOLDERS` (environments,
  caches, `node_modules`, at any depth) and one `--globs '!/<folder>'` per folder of
  `ROOT_ONLY_FOLDERS` (build output and `.aletha`, at the root), the lists the ruff preset skips
  (`packages/core/src/lint-preset-rows.ts`), as its `respect-gitignore = false` does for ruff.
- **Suppressions are counted.** ast-grep drops a finding on the line of, or the line after, an
  `ast-grep-ignore` comment, and a bare one also hides its own `no-comments` finding; a bare
  `# ast-grep-ignore` at the top of a file followed by a blank line hides every finding in the
  file. `ast-grep scan` has no flag to turn that off. After the scan Aletha reads the same files
  (the rules' languages' extensions, `packages/cli/src/rules/suppressions.ts`, the same folders
  skipped) and adds a run with one result per `ast-grep-ignore`, rule `ast-grep/suppression`,
  before `parseSarifResults` reads the log: a suppression is a new count, as `nolintlint` and
  `--ignore-noqa` make it for the other linters, so even the file-wide one, which hides several
  findings for one count, fails `ratchet check`. A string holding the text counts too.
- **Pin (#809, decided in #682).** `AST_GREP_VERSION = "0.51.3"` in `run.ts`, the workspace's
  `@ast-grep/cli` devDependency; `run.test.ts` holds the two equal. Without `--ast-grep` the
  command runs the `npx` next to the running Node (`dirname(process.execPath)`, #953):
  `npx --yes --prefix <rules dir> --package=@ast-grep/cli@0.51.3 ast-grep scan -c <rules dir>/sgconfig.yml --format sarif <file options> .`,
  the form `aletha init` pins the CLI with on a root without `package.json` (#777); it needs Node
  24 and, on the first run, the network. `--ast-grep <path>` runs that executable instead (the
  tests and the driver pass the workspace's `node_modules/.bin/ast-grep`).
- **What the scanned repository can and cannot pick.** The config goes by its absolute path, so a
  `sgconfig.yml` in the root is never read. Without `--prefix`, `npx` would run an
  `@ast-grep/cli@0.51.3` from the working directory's `node_modules` (measured: a planted bin ran)
  and read its `.npmrc`, so `--prefix` points npx at the rules folder, which holds neither. The
  child gets no `npm_config_*` variable (any case), which npm and pnpm fill from the repository's
  config for a script they run. `--ast-grep` is made absolute against the working directory before
  the root becomes the child's; no shell takes part. `npx` is not looked up on `PATH`, and the
  child's `PATH` starts with the running Node's folder, so the `#!/usr/bin/env node` of `npx` and
  of ast-grep's launcher finds that Node: under `npm run` (or any `PATH` with
  `<repo>/node_modules/.bin` first) a repository-planted `npx` or `node` does not run (#953;
  `pnpm promote`'s bundle guard admits the one `execPath` line, which names `npx`). Without an
  `npx` next to the running Node (a distribution's `nodejs` without npm, Bun) the command exits 1:
  `rules: cannot run <folder>/npx: … Fix: install npm next to the Node in <folder>, or pass --ast-grep <path> to an ast-grep executable`.
  Windows (`npx.cmd`) is not handled: the child is spawned without a shell. Outside Aletha, the
  user's own npm config (`~/.npmrc`, the global one) picks the registry and proxy for the
  download.
- **Rejected: Semgrep CE.** LGPL-2.1, and it needs a Python runtime.

### Rules per language

Each language ticket adds its row. "Out of reach" is what the rules do not see, stated so no one
relies on it.

| Language | Rule                                  | Reported                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Allowed                                                                                                                                                                                                                                                                                                     | Out of reach                                                                                                                                                                                                                                                         |
| -------- | ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Python   | `python/no-comments`                  | every comment, `# noqa`, `# type: ignore` and `# pragma` included (an exception is a config change); a string statement that follows other code (`"a string used as a comment"`, an attribute docstring) or opens an `if`, `else`, `for`, `while`, `with`, `try` or `except` block                                                                                                                                                                                                                                                                                                                                                                                                                                | a `#!` line as the module's first child; a PEP 263 encoding line (`^[ \t\f]*#.*?coding[:=][ \t]*[-\w.]+`) as its first child, or its second after a comment; module, class and function docstrings (a string statement with only comments before it, directly in the module or in a class or function body) | blank lines before the shebang or encoding line (ast-grep has no line-number condition, so `\n#!…` passes though Python reads no shebang there)                                                                                                                      |
| Python   | `python/no-imperative-timers`         | `time.sleep(…)`, `asyncio.sleep(…)`, `trio.sleep(…)` and `anyio.sleep(…)`, also through `import time as t`, `from time import sleep [as s]`, `from time import *`, at any depth                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `asyncio.sleep(0)`, `trio.sleep(0)` and `anyio.sleep(0)` with the literal `0` (the event loop's yield)                                                                                                                                                                                                      | the function passed on or stored (`wait = time.sleep`), `getattr(time, "sleep")`, `__import__`, `importlib`, `threading.Timer`, `loop.call_later`                                                                                                                    |
| Python   | `python/no-flake-workarounds/skipped` | `pytest.mark.skip` anywhere (decorator, `pytestmark`, `pytest.param(marks=…)`); `pytest.mark.xfail` without `strict=True` or with `run=False` (pytest's default `strict=False` passes a failing and a passing run alike); `pytest.mark.skipif(True, …)` and `condition=True`; `unittest.skip`; `unittest.skipIf(True, …)`; `unittest.skipUnless(False, …)`; `pytest.skip(…)`, `pytest.xfail(…)`, `<x>.skipTest(…)` and `raise unittest.SkipTest` unless inside an `if` whose condition is not the literal `True` (in the same function); also through `import pytest as pt`, `from pytest import mark [as m]`, `from pytest import skip, xfail`, `from unittest import skip, skipIf, skipUnless, SkipTest [as …]` | `skipif(<condition>)`, `skipIf(<condition>)`, `skipUnless(<condition>)` with a condition that is not that literal; `pytest.importorskip`; `pytest.mark.xfail(strict=True)` (the test runs and fails if it passes, as the ESLint rule allows `test.fails`)                                                   | a condition that is always true but not the literal (`skipif(1)`, `skipif("True")`), a skip through a helper or a variable, `pytest.skip.Exception`; config: `xfail_strict = true` (which would make a bare `xfail` strict), `--deselect`, `-k` and `collect_ignore` |
| Python   | `python/no-flake-workarounds/retried` | `@flaky`, `@flaky(…)`, `@flaky.flaky` (package `flaky`, also as `from flaky import flaky as retry`); `pytest.mark.flaky` anywhere (pytest-rerunfailures)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | a local function named `flaky` that is not imported from `flaky`                                                                                                                                                                                                                                            | `--reruns` in `pytest.ini` or `tox.ini` (no INI grammar in ast-grep; `pyproject.toml` and `setup.cfg` are protected paths of `aletha init`), other retry plugins (`pytest-retry`)                                                                                    |
| Java     | `java/no-comments`                    | every `//` and `/* */` comment, Javadoc included as the ESLint rule reports JSDoc, `//noinspection` and `// @formatter:off` included (an exception is a config change)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | annotations such as `@SuppressWarnings` (code, not comments); `//` and `/*` inside a string or text block                                                                                                                                                                                                   | files not ending in `.java`: ast-grep 0.51.3 maps Java to that extension only                                                                                                                                                                                        |
| Java     | `java/no-imperative-timers`           | `Thread.sleep(…)` and `java.lang.Thread.sleep(…)`; `TimeUnit.<UNIT>.sleep(…)`, also qualified as `java.util.concurrent.TimeUnit`; `<UNIT>.sleep(…)` after `import static java.util.concurrent.TimeUnit.<UNIT>` or `.*`; `sleep(…)` after `import static java.lang.Thread.sleep` or `.*`, at any depth                                                                                                                                                                                                                                                                                                                                                                                                             | Awaitility's `await().atMost(…)`, `future.get(timeout, unit)`, `latch.await(timeout, unit)`; other `TimeUnit` methods (`SECONDS.toMillis(1)`); `sleep(…)` in a class, interface, enum or record that declares its own `sleep` method                                                                        | a `TimeUnit` in a variable (`unit.sleep(1)`), `<thread instance>.sleep(…)` (`t.sleep(1)`, `currentThread().sleep(…)`), `sleep(…)` in a subclass of `Thread`, Guava's `sleepUninterruptibly`, `LockSupport.parkNanos`, `Object.wait(timeout)`                         |
| Java     | `java/no-flake-workarounds/skipped`   | `@Disabled` (JUnit 5) and `@Ignore` (JUnit 4), with or without a reason, on a method or a class, also fully qualified; any annotation with that simple name, whichever package it comes from                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | the conditional annotations (`@DisabledOnOs`, `@DisabledIf…`, `@EnabledIf…`, `@EnabledOnJre`), as the ESLint rule allows `skipIf(<condition>)`; `Assumptions.assumeTrue(<condition>)`                                                                                                                       | an annotation of one's own meta-annotated with `@Disabled`; `assumeTrue(false)`; TestNG's `@Test(enabled = false)`; config: Surefire `<excludes>`, `junit.jupiter.conditions.deactivate`                                                                             |
| Java     | `java/no-flake-workarounds/retried`   | `@RetryingTest` (JUnit Pioneer) and `@RepeatedIfExceptionsTest` (rerunner-jupiter), also fully qualified                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `@RepeatedTest` (every repetition must pass, so it surfaces a flaky test instead of hiding it)                                                                                                                                                                                                              | Surefire's `rerunFailingTestsCount` and Gradle's test-retry plugin (`pom.xml`, `build.gradle(.kts)`: protected paths of `aletha init`); TestNG's `retryAnalyzer`; an own retry extension                                                                             |

## Packaging

- **Inside `aletha`, no package per stack (owner, #675).** Detection, protected paths and gate
  rows stay in the `aletha` package.
- **A framework's ESLint preset** stays in `@aletha/eslint-plugin` next to `react` and `electron`
  ([eslint-plugin.md](eslint-plugin.md)), not in a verifier package (#273). That package is
  published as `eslint-plugin-aletha` and loaded by the repo's own ESLint, while a verifier package
  `@aletha/verify-<stack>` is inlined in the CLI bundle, which ESLint never loads.
- **The verifier part of a stack** (the framework reference V-1's generator needs) is a package
  `@aletha/verify-<stack>`: [Verifier packages](verify-skill.md#verifier-packages-273).

## Framework presets (G-7)

A framework preset has these parts:

- a stack row in `STACKS` (`packages/core/src/init-detect.ts`; the first match wins, so a
  framework row goes before the rows it would otherwise fall into; the `node` fallback's fact is
  built from the rows, so the row is all detection needs; Angular's row is #798);
- the framework's files (templates, `.vue` and other component files) in the ratchet config
  (`ratchetEslintConfig`, `SOURCE_FILES`) and in the filter of the ratchet row's edit command
  (`ratchetEdit`), both in `packages/core/src/init-gate.ts`;
- its generated folders in `IGNORED` (`packages/core/src/init-gate.ts`; Angular's `.angular`,
  #798) and the build config its CLI reads in `INITIAL_PROTECTED_PATHS`
  (`packages/core/src/init-policy.ts`; Angular's `angular.json`, #798);
- a preset whose rule names the fix for derived state held in an effect or watcher;
- a reference fixture in the shape of [reference-fixtures.md](reference-fixtures.md).

Order: Angular first (#689; #274 already decided its verifier), then Vue/Nuxt (#688) and SolidJS
(#690).

## Fixtures outside JavaScript

[reference-fixtures.md](reference-fixtures.md) assumes a pnpm workspace per fixture. A fixture in
another language grows a second shape, decided in the first stack-pack ticket that adds one.
