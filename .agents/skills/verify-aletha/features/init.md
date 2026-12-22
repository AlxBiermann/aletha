---
covers:
  - "packages/cli/src/init/index.ts"
  - "packages/cli/src/init/setup/**"
  - "packages/cli/src/init/*.test.ts"
  - "packages/cli/src/verify-skill/template/correct/**"
  - "packages/core/src/pr-template*"
  - "fixtures/init/hooks/**"
last_verified: 2026-12-22
status: verified
---

# init

## Sub-features

- `aletha init [--root DIR] [--harness NAMES] [--repo OWNER/REPO] [--cli COMMAND-LINE]` sets a
  repository up (PRD J1). With `--local` it sets the repository up in its local folder instead and
  changes nothing in the repository (map `init-local`); `--base` is refused without `--local`. It prints the six detection lines of `init detect`, then one line per
  planned path (`created:`, `updated:` or `kept:` and the path), one `hooks:` line per wired
  harness, then `init: A created, B updated, C kept` with the counts, `next:` and the numbered next
  steps. Exit 0.
- Inputs: the harnesses are `--harness` (names of claude, omp, cursor, codex, separated by commas),
  else the detected ones, and none is allowed; with `--local` the same flag picks the harnesses
  whose user-level files `init --local` wires (feature map `init-local`). The CLI's command line, written into every file
  that calls it, is `--cli`, else the package manager's (`pnpm exec aletha`, `npx aletha`); on a
  root without `package.json` it is this aletha's npm release, `npx --yes aletha@<version>` with
  the `version` of `packages/cli/package.json` (`0.1.0` in a checkout); `aletha update` moves a
  recorded older pin of that form to the running release (the `update` map, #779). The
  repository is `--repo`, else the GitHub repository of the remote `origin` (https and ssh forms)
  when the root is the top folder of a git work tree. To create a policy in a nested project
  or with a non-GitHub `origin`, pass `--repo OWNER/REPO` explicitly.
- The stack line lists all matches in detection order (`init-detect` map). The ratchet applies
  each matching preset once in this order after `node`: `react` (Next or Vite + React),
  `electron`, `solid`, `angular`, `vue` (Vue or Nuxt). The first stack stays primary for a fixture or verifier. Test
  scripts get only `test`. Angular adds TypeScript and template parsing: `node` judges external
  `.html` files and inline templates attributed to the component's `.ts` file, including templates
  extracted from test scripts such as `app.spec.ts`. Both the full
  ratchet and its edit command include these files. The baseline step names
  `aletha@<CLI version>` when the written commands run it and the manifest lacks it, `typescript-eslint`,
  `@angular-eslint/template-parser` and `@angular-eslint/eslint-plugin-template` in that order.
  Vue and Nuxt add `vue-eslint-parser` once to the installation step, after `typescript-eslint`
  when enabled. The full row and its edit command judge `.vue` components' `<script>` and
  `<script setup>` with `node` and all matching framework rules, including `aletha/no-derived-watch`.
- The paths, in the order of the report: `.agents/skills/correct` (the correction skill, #1205);
  `.agents/skills/create-verification-skill` (the generator skill; `groom-task` and `work-task` are only installed with `--local`); with `claude`,
  `.claude/skills`, a symlink to `../.agents/skills`; each harness's
  stop-hook file (`.claude/settings.json`, `.codex/hooks.json`, `.cursor/hooks.json`,
  `.omp/hooks/pre/aletha.ts`); `.aletha/policy.json`; `.aletha/gate.json`; an empty
  `.aletha/corrections.jsonl`; `eslint.config.ratchet.mjs` on a root with `package.json`; each
  detected build tool's lint preset config (`.aletha/ratchet/ruff.toml` for uv, Poetry and pip,
  `.aletha/ratchet/.golangci.yml` for Go, `.aletha/ratchet/clippy.toml` for Cargo,
  `.aletha/ratchet/dependency-cruiser.cjs` for an Electron app whose main process, preload script
  and page `init` finds by name (#1231),
  `.aletha/ratchet/phpmd.yml` for Composer, `.aletha/ratchet/checkstyle.xml` for Maven, and for
  Gradle with `checkstyle.init.gradle` and `spotbugs.init.gradle` beside it);
  with CI `github-actions`, `.github/workflows/aletha.yml`;
  `.github/pull_request_template.md` (#1203: goal, proof, protected paths, where to look first; the
  CLI line in its commands; it says that the check and the job enforce it once the workflow runs, and
  is not written with CI `gitlab-ci`); `AGENTS.md` (at most 60 lines: the gate, the
  enforcement table between `<!-- aletha:rules -->` and `<!-- /aletha:rules -->` with one row per rule
  whose check or hook this run writes or finds, and how to work with the rules, #1231; on a
  root with the ratchet its rules name the ratchet's `update` and `admit` commands and that the
  gate accepts admitted counts only in a change to the ratchet config, the root `package.json` or
  its pnpm, npm, Yarn or Bun lockfile, #795, and with a lint preset to a file under
  `.aletha/ratchet/` or the preset's admission paths, `pyproject.toml` and the lockfile for ruff,
  `go.mod` and `go.sum` for golangci-lint, `**/Cargo.toml`, `.cargo/config.toml`,
  `rust-toolchain.toml` and `rust-toolchain` for clippy, `composer.json` and `composer.lock` for
  PHPMD, with `psalm.xml` and `psalm.xml.dist` for Psalm, `pom.xml` for Checkstyle and SpotBugs on Maven; with a build tool they name `aletha` among what is
  upgraded and `.aletha/gate.json` among those paths, #821, and without ESLint and a lint preset
  no config a rule is turned on in);
  `.gitignore` with the line `.aletha/.cache/`; last `.aletha/installed.json`.
- `.aletha/installed.json` records what the run wrote from a template (#743): its `inputs` are
  `--cli`, the harnesses of an existing manifest together with this run's, and the repository
  the run resolved, else the recorded one; its `files` keep every earlier entry and add, for
  each file of the skills `correct` and `create-verification-skill` (`.agents/skills/<skill>/<file>`, including
  `references/vue.md` for Vue's Vite preview and pnpm install checks),
  `.aletha/policy.json`, `.aletha/gate.json`, `eslint.config.ratchet.mjs`, `.aletha/ratchet/ruff.toml`,
  `.aletha/ratchet/.golangci.yml`, `.aletha/ratchet/clippy.toml`, `.aletha/ratchet/phpmd.yml`,
  `.aletha/ratchet/checkstyle.xml`, both `.aletha/ratchet/*.init.gradle`, `.github/workflows/aletha.yml`,
  `.github/pull_request_template.md` and `AGENTS.md` that the run creates,
  `{"written": h, "rendered": h}` with `h` = `sha256:` and the SHA-256 of the file's bytes. A
  kept file gets no entry; the hook files, `.claude/skills`, the corrections file and
  `.gitignore` are never recorded. A second run renders the same bytes and reports it `kept`; a
  run that adds a harness or a file reports it `updated`. One that is not JSON or that
  `readInstalled` refuses (a hash `md5:…`) stops the run:
  `init: .aletha/installed.json: <issue>; correct the file or move it away, then run again`.
- The workflow is `gate workflow`'s text for the CLI's command line, the install (with
  `package.json`) and the detected build tools with the root's names, as `gate workflow --root .`
  renders it: its `judge` sets up each build tool's toolchain after `actions/setup-node`
  (`actions/setup-java` for Maven and Gradle, the Rust toolchain for Cargo) and fetches its
  dependencies in `pr/` after the npm installs (`cargo fetch --locked` with `Cargo.lock`). A root
  without build tools gets the same bytes as before build tools were passed.
- The static rows of the gate config name the published check run they belong to (#1200): `ratchet`,
  `boundaries` (an Electron layout), `skills`, `corrections` and `rule-table` in `guardrails`, `feature-map` and `map-drift` in `feature-map`, and the
  last built-in row `evidence` (#1201) in `evidence`; `stop.reflect.afterMinutes` is 60 (#1206). For a
  kept gate config without a check in a group a next step names the row or key to add, one per group.
- The row `rule-table` (built-in, #1231) is planned where `AGENTS.md` holds the enforcement table or
  this run writes it. With the table there and a kept gate config without the row, the row is a next
  step. The row `boundaries` runs dependency-cruiser over the Electron app's source, never over build
  output or what git ignores, and is red when nothing of one process was read; its package joins the
  install step. An Electron app whose layout is not found gets no row and no file: a next step names
  `gate boundaries` with its patterns and the row to add.
- Each harness's hook file holds its stop hook and the edit hook
  (PRD J2 step 3): a `PostToolUse` group (matcher `Write|Edit|MultiEdit|NotebookEdit`, timeout 30)
  running `<cli> hook edit --harness claude`, and in the omp module a `tool_result` handler for
  `edit` and `write` running `<cli> hook edit --harness omp`; for Cursor a `postToolUse` handler
  (matcher `Write`) and for Codex a `PostToolUse` group (matcher `^apply_patch$`), both #1204. The
  `hooks:` line says `hooks: claude: stop and edit hook in .claude/settings.json`. On a root without
  `package.json` no gate row has an `edit` command, so every harness gets the stop hook only:
  `hooks: claude: stop hook in .claude/settings.json; no edit hook: no row of the gate takes edited files`.
- Claude Code's file and the omp module hold the session-start hook too, with or without an edit hook (#733): a `SessionStart` group without a matcher (timeout 30) running `<cli> hook start --harness claude`, and `session_start` and `session_switch` handlers running `<cli> hook start --harness omp`; the `hooks:` lines stay as they are. Both omp handlers skip subagents (`ctx.agent.kind === "sub"`) and record the main session synchronously before its first tool runs (#757).
- The written gate config gives only the `ratchet` row an `edit` command, the one the edit hook
  runs: of the edited files it keeps those the ratchet config judges (its extensions, the
  TypeScript ones only in a TypeScript repository, outside `node_modules`, `dist`, `build`, `out`,
  `.next`, `coverage` and `.aletha`), lints them with `eslint.config.ratchet.mjs` and
  `--no-warn-ignored` into a report of the run's own (`mktemp` under `.aletha/.cache/`, removed
  on exit), then runs the CLI's
  `ratchet check --files` over them with `--eslint-json` and that report. With no such file it
  ends green.
  The script rows run package scripts, which take no file list, and get no `edit`.
- Nothing that exists is overwritten. A hook file is merged (`updated`, the hooks that are there
  stay) or `kept` when it already holds the entry. A policy and a gate config the product's own
  reader accepts are kept byte for byte (a local-tracker policy without `board` too, #921), as are the ratchet config, the corrections file, the
  workflow, the generator's folder and the link. `.gitignore` gets the line appended unless a line
  ignores the cache folder. An `AGENTS.md` is never touched: unless it already names the gate's
  command, the text to add is printed as a next step. A `.claude/skills` folder of the
  repository's own is kept, and the `ln -s` for the generator skill is a next step.
- A pull-request template of the repository's own is kept wherever GitHub reads one (the root,
  `docs/`, `.github/`, a `PULL_REQUEST_TEMPLATE/` folder), and no second is created; unless it names
  `evidence summary` the lines to add are a next step.
- Every path is planned before the first is written. One problem anywhere prints each problem as
  `init:`, the path, the problem and its fix, then `init: nothing was written`, exit 1: a hook
  file `planStopHook` cannot merge, an existing policy or gate config that is not JSON or that the
  reader refuses (one line per key), a `.claude/skills` that is a file or a link to anywhere else,
  a file where a folder is needed, a folder where a file is needed, a `--cli` the workflow cannot
  hold, and a policy to write without a known repository (`pass --repo`).
- Writes stay below the root. A symlink in place of a folder on a planned path (`.claude`,
  `.aletha`, `.agents`, `.omp` and deeper) is refused wherever it points, as is a symlink in place
  of a planned file; its target is printed with control characters escaped. A new file and the
  link are created exclusively and an existing file is opened without following a link.
- Refused after the detection lines, one `init:` line each, then `init: nothing was written`,
  exit 1: a `--harness` name that is none of the four, a `--cli` that is blank or holds a C0 or
  C1 control character (line breaks, NEL, ESC, TAB, NUL) or a line or paragraph separator (core's
  `isCliLine`), a `--repo` that is not `<owner>/<repo>` of letters, digits, `_`, `.` and `-` or
  has a `.` or `..` part (core's `isRepoName`; both rules are also those of
  `.aletha/installed.json`'s `inputs`), and no `--cli` on a root
  without `package.json` when this aletha's version is no npm release (anything but a plain
  `<major>.<minor>.<patch>` other than `0.0.0`, such as `0.2.0-rc.1`):
  `init: --cli: no package.json here pins aletha, and this aletha (<version>) is no npm release to pin: pass the command line that runs it, such as --cli "npx --yes aletha@<release>"`
  (a checkout's version is a release, so `packages/cli/src/init/setup/inputs.test.ts` asserts
  this refusal, not the driver).
  What the detection refuses (no manifest, two managers' lockfiles and the rest of `init-detect`)
  is refused before, without detection lines.
- A root without `package.json` that `init detect` knows by a build tool (`Cargo.toml`, `pom.xml`
  and the rest of `BUILD_TOOLS`) is set up as a root with one, except: its
  `.aletha/gate.json` holds the build tools' rows, the `ratchet` row (below) and the built-ins
  (no script rows), no `eslint.config.ratchet.mjs` is written, the workflow
  has no npm install step (its build tools' toolchain steps only), and neither the next
  steps nor the `AGENTS.md` text name ESLint or the plugin (`gate workflow` without `--install`);
  without a linter to install the baseline next step names no install
  (`Create the baseline and commit .aletha/baseline.json:`).
- A root with a build tool (with or without `package.json`) gets Aletha's own rules (#821) as one
  SARIF step `aletha-rules` of the `ratchet` row (phase `static`), after the lint presets' steps,
  one per root whatever the number of build tools:
  `rm -rf .aletha/.cache/ratchet-aletha-rules && mkdir -p .aletha/.cache/ratchet-aletha-rules && ( <cli> rules --out .aletha/.cache/ratchet-aletha-rules/aletha-rules.sarif )`,
  then `--sarif .aletha/.cache/ratchet-aletha-rules/*.sarif`, admitting new rules on a change to
  `.aletha/gate.json` (which holds the pinned CLI line; with `package.json` the npm paths too).
  The baseline next step, the gate step and the `AGENTS.md` text read the same steps, so the
  first baseline holds the rules' findings. A root with `package.json` alone gets no such step:
  its gate config is byte for byte the one without it.
- A Maven root gets `.aletha/ratchet/checkstyle.xml` (#828) with `CyclomaticComplexity` 10,
  `ParameterNumber` 4, `NestedIfDepth`, `NestedForDepth` and `NestedTryDepth` 2 (three levels
  allowed), `MethodLength` 60 (`countEmpty=false`) and `FileLength` 400 including comments
  and blanks. Only `ratchet-exec` runs Maven: `mvn -B -q -T1` or `./mvnw -B -q -T1` with `mvnw`,
  Build Helper 3.9.0 to add each module's test sources, then the Checkstyle 3.6.0 plugin.
  The step checks Maven's plugin configuration events for the root config and requires
  a separate SARIF file for each reactor coordinate under
  `.aletha/.cache/ratchet-checkstyle/`. Both rows admit on `.aletha/ratchet`, `.aletha/gate.json`
  and `pom.xml`. The first baseline runs every step but names no install for Maven's.
- After Checkstyle the same row runs SpotBugs over the main classes (#831): `compile` and the
  goal of `spotbugs-maven-plugin` 4.10.5.0, one log per module with classes under
  `.aletha/.cache/ratchet-spotbugs/`. It refuses a goal the POM skips, narrows or redirects, and a module whose Java sources were not compiled into classes.
- A Gradle root gets the same Checkstyle config and two init scripts (#830, #831), and its
  `ratchet-exec` row runs `gradle -q` (`./gradlew -q` with `gradlew`) with
  `--init-script .aletha/ratchet/checkstyle.init.gradle … :alethaCheckstyle`, then with
  `spotbugs.init.gradle … :alethaSpotbugs`. Checkstyle 12.3.1 reads the Java files of all source
  sets, SpotBugs 4.10.5 the main classes. Each step refuses a task that did not run, left files
  out, has changed settings or no report, and a build without Java. No build script changes, and
  the row admits on `.aletha/ratchet` and `.aletha/gate.json`. A root with Maven and Gradle runs
  both tools once, by Maven, and gets no init script.
- A Python root (uv, Poetry, pip; rivals excepted) gets ruff's lint preset (#802):
  `.aletha/ratchet/ruff.toml` sets `respect-gitignore = false` (no unprotected `.gitignore` or
  `.ignore` line hides a tracked file), `exclude` with ruff's default list without `dist`
  (environments, caches and dependencies such as `node_modules`, at any depth) and
  `extend-exclude` with the other folders the ESLint ratchet config ignores and `.aletha` at the
  root only (`./build`, …, so a package such as `src/build` is linted), and selects only `C901`, `PLR0913`, `PLR0915` and
  `PLR1702` with `max-complexity = 10`, `max-args = 4`, `max-statements = 60` and
  `max-nested-blocks = 3` (`preview` with `explicit-preview-rules`), and the `ratchet` row (phase
  `static`, no `edit` without ESLint) runs, after ESLint when there is a `package.json`,
  `rm -rf .aletha/.cache/ratchet-ruff && mkdir -p .aletha/.cache/ratchet-ruff && ( uv run --no-sync ruff check --config .aletha/ratchet/ruff.toml --ignore-noqa --output-format sarif --output-file .aletha/.cache/ratchet-ruff/ruff.sarif --exit-zero . )`
  (`poetry run ruff`, `python -I -m ruff` for the others), then the `aletha-rules` step (see the
  bullet on Aletha's own rules), then `ratchet check` with
  `--sarif .aletha/.cache/ratchet-ruff/*.sarif .aletha/.cache/ratchet-aletha-rules/*.sarif`, admitting new rules on a change to
  `.aletha/ratchet`, `pyproject.toml`, the lockfile (`requirements.txt` for pip) and `.aletha/gate.json`, after the
  npm paths only with `package.json`. The baseline next step starts
  ``Install ruff with `uv add --dev ruff` `` (Poetry: `poetry add --group dev ruff`; pip: a
  pinned line `ruff==<version>` in requirements.txt, then
  `python -I -m pip install -r requirements.txt`), after ESLint's packages with `package.json`;
  the row's `fix` names the same install (`install its tool (ruff with …)`), and the gate step
  names `ratchet` red too.
- A Go root (`go.mod` or `go.work`) gets golangci-lint's lint preset (#823):
  `.aletha/ratchet/.golangci.yml` (`version: "2"`, `relative-path-mode: wd`, the standard
  linters plus `cyclop` with `max-complexity: 10`, `funlen` with `lines: 60`, revive's
  `argument-limit` 4, `max-control-nesting` 3 and `file-length-limit` 400, `godox` counting
  `nolint`, `/nolint`, `revive:disable`, `Code generated` and `// Code generated` comments,
  `nolintlint` with `require-specific`, `generated: disable`, `node_modules` excluded at any depth
  and the other folders the ESLint ratchet ignores and `.aletha` at the root, and no issue caps
  and `uniq-by-line: false`), and the `ratchet` row (phase `static`, no `edit` without ESLint),
  over the folders of the module's packages that `go list -deps ./...` reaches, runs
  `rm -rf .aletha/.cache/ratchet-golangci-lint && mkdir -p .aletha/.cache/ratchet-golangci-lint && ( packages=$(go list -mod=readonly -deps -f '{{if .Module}}{{if .Module.Main}}{{.Dir}}{{end}}{{end}}' ./...) && go run -mod=readonly github.com/golangci/golangci-lint/v2/cmd/golangci-lint run --config .aletha/ratchet/.golangci.yml --output.text.path stderr --output.sarif.path .aletha/.cache/ratchet-golangci-lint/golangci-lint.sarif --issues-exit-code 0 $packages )`,
  then the `aletha-rules` step, then `ratchet check` with
  `--sarif .aletha/.cache/ratchet-golangci-lint/*.sarif .aletha/.cache/ratchet-aletha-rules/*.sarif`, admitting
  new rules on a change to `.aletha/ratchet`, `go.mod`, `go.sum` and `.aletha/gate.json`. The baseline next step and
  the row's `fix` name the install
  ``golangci-lint with `go get -tool github.com/golangci/golangci-lint/v2/cmd/golangci-lint@<version>` ``.
- A Cargo root gets clippy's lint preset (#835): `.aletha/ratchet/clippy.toml` with
  `cognitive-complexity-threshold = 10`, `too-many-arguments-threshold = 4`,
  `too-many-lines-threshold = 60` and `excessive-nesting-threshold = 4` (clippy counts the
  function's body), and a `ratchet-exec` row (phase `exec`: clippy compiles the crates) before
  `ratchet`, which runs
  `rm -rf .aletha/.cache/ratchet-clippy && mkdir -p .aletha/.cache/ratchet-clippy && ( CLIPPY_CONF_DIR=.aletha/ratchet cargo clippy --locked --workspace --all-targets --message-format=json -- --cap-lints warn --force-warn clippy::cognitive_complexity --force-warn clippy::too_many_arguments --force-warn clippy::too_many_lines --force-warn clippy::excessive_nesting > .aletha/.cache/ratchet-clippy/clippy.json && clippy-sarif --input .aletha/.cache/ratchet-clippy/clippy.json --output .aletha/.cache/ratchet-clippy/clippy.sarif )`
  (`cargo clippy` without `--locked` on a root without `Cargo.lock`), then `ratchet check` with
  `--sarif .aletha/.cache/ratchet-clippy/*.sarif`, admitting new rules on a change to
  `.aletha/ratchet`, any `Cargo.toml` (the quoted glob `':(glob)**/Cargo.toml'`, so a workspace
  member's manifest too, #997), `.cargo/config.toml`, `rust-toolchain.toml`, `rust-toolchain`
  and `.aletha/gate.json`; the `ratchet` row runs only the `aletha-rules` step, with the same
  admission paths. A compile error ends the row red before any log. The baseline next step and
  the row's `fix` name the install: a `rust-toolchain.toml` that pins the toolchain with clippy,
  and `cargo install --locked clippy-sarif@<version>`.
- A Composer root gets PHPMD's lint preset (#838): `.aletha/ratchet/phpmd.yml`, a PHPMD 3
  ruleset with `CyclomaticComplexity` (`maximum: 10`), `ExcessiveParameterList` (`maximum: 4`),
  `ExcessiveMethodLength` (`maximum: 60`) and `ExcessiveClassLength` (`maximum: 400`), both
  lengths with `ignore-whitespace: true`, and a `ratchet-exec` row (phase `exec`: PHPMD loads the
  project's Composer autoloader) after the build tool's and configured tools' rows, whose step
  refuses a root whose path has a folder starting with `.git`, `.svn`, `CVS`, `.bzr`, `.hg` or
  `SCCS`, then runs `"$root/vendor/bin/phpmd" analyze --ruleset phpmd.yml --strict --quiet --ignore-violations-on-exit`
  from `.aletha/ratchet`, with `--exclude "node_modules/*"` and `--exclude "$root/<folder>/*"` for
  `vendor` and the build output folders, and in a Symfony app (`symfony/framework-bundle` in
  `composer.json`, read at each run) `var/` and `config/reference.php` (#1234), into `.aletha/.cache/ratchet-phpmd/phpmd.sarif` and
  `phpmd.txt` (a parse error's line of the text report goes to stderr, the exit kept), then
  `ratchet check` with `--sarif .aletha/.cache/ratchet-phpmd/*.sarif`, admitting new rules on a
  change to `.aletha/ratchet`, `composer.json`, `composer.lock` and `.aletha/gate.json`; the
  `ratchet` row runs only the `aletha-rules` step. The baseline next step and the row's `fix`
  name the install ``phpmd with `composer require --dev phpmd/phpmd:^3` (pinned in `composer.lock`)``.
- A Composer root with `psalm.xml` or `psalm.xml.dist` gets a `psalm` step after PHPMD's in the
  same `ratchet-exec` row (#839), run with the repository's own config, which `init` leaves as it
  is and writes none for: `{ vendor/bin/psalm --no-progress --no-cache --ignore-baseline --report-show-info=false --output-format=count --report=.aletha/.cache/ratchet-psalm/psalm.sarif || [ "$?" -eq 2 ]; }`
  (exit 2, errors found, passes on), then `ratchet check` reads both logs
  (`--sarif .aletha/.cache/ratchet-phpmd/*.sarif .aletha/.cache/ratchet-psalm/*.sarif`), admitting
  new rules also on `psalm.xml` and `psalm.xml.dist`. The baseline next step names both installs
  (``… and psalm with `composer require --dev vimeo/psalm` (pinned in `composer.lock`)``), the
  row's `fix` both, separated by a semicolon. A Composer root without a Psalm config gets PHPMD
  alone.
- A root with `package.json` and a build manifest is set up as one without the manifest, rival Python
  lockfiles included (their tools get no row and no toolchain step), and its `.aletha/gate.json` gets each build tool's row (`maven-verify`
  running `./mvnw -B verify` with `mvnw` at the root, else `mvn -B verify`; `gradle-check`,
  `cargo-test`, `pytest`, `phpunit`, `go-test`), phase `exec`, after the script rows and before
  the ratchet rows; no build tool gets a ratchet row of its own (a lint preset's step and Aletha's
  own rules join `ratchet`, or `ratchet-exec` for an `exec` linter such as clippy or PHPMD).
  Rival Python lockfiles (`uv.lock` and `poetry.lock` next to `pyproject.toml`) get no row and
  no ruff step or config; a next step names both files with their tools (delete the
  stale one, then add the remaining tool's row) and both candidate rows,
  `{"id":"pytest","run":"poetry run pytest"}` and `{"id":"pytest","run":"uv run pytest"}`.
- A Python root (uv, Poetry, pip; rivals excepted) with `mypy.ini` or `.mypy.ini` at the root
  gets a `mypy` row (#804), phase `exec`, right after its build tool's row: `uv run --no-sync mypy --no-incremental .`
  (`poetry run mypy --no-incremental .`, `python -I -m mypy --no-incremental .`), its `fix` naming
  the pinned install (``install mypy with `uv add --dev mypy` (pinned in `uv.lock`), then `uv sync` ``;
  Poetry `poetry add --group dev mypy`; pip a line `mypy==<version>` in `requirements.txt`). A
  `[tool.mypy]` table in `pyproject.toml` or `setup.cfg` is not seen by names and gets no row.
- A Python root (uv, Poetry, pip; rivals excepted) with `.importlinter` at the root gets an
  `import-linter` row (#807), phase `exec`, after its build tool's row and the `mypy` row:
  `uv run --no-sync lint-imports --config .importlinter --no-cache`
  (`poetry run lint-imports --config .importlinter --no-cache`,
  `python -I -c "import sys; from importlinter.cli import lint_imports_command; sys.exit(lint_imports_command())" --config .importlinter --no-cache`),
  its `fix` naming the pinned install
  (``install import-linter with `uv add --dev import-linter` (pinned in `uv.lock`), then `uv sync` ``;
  Poetry `poetry add --group dev import-linter`; pip a line `import-linter==<version>` in
  `requirements.txt`) and that a broken contract is fixed at the import, a changed contract being
  a change to the protected `.importlinter`. Contracts in `pyproject.toml`
  (`[tool.importlinter]`) or `setup.cfg` are not seen by names and get no row. `init` leaves
  `.importlinter` as it was.
- A Go root (`go.mod` or `go.work`) with `.golangci.yml`, `.golangci.yaml`, `.golangci.toml` or
  `.golangci.json` at the root gets a `depguard` row (#824), phase `exec` (the config can load
  `goplugin` custom linters), right after
  `go-test`: the module's packages as the golangci-lint step lists them, then
  `go run -mod=readonly github.com/golangci/golangci-lint/v2/cmd/golangci-lint run --enable-only depguard --issues-exit-code 1 $packages`,
  with the depguard rules of the repository's own config. Its `fix` names the pinned install
  (``install golangci-lint with `go get -tool github.com/golangci/golangci-lint/v2/cmd/golangci-lint@<version>` (pinned in `go.mod` and `go.sum`)``),
  that a crossing import is fixed at the import, that a config without depguard rules gets
  depguard's default rule `Main` (the standard library alone) until the boundaries are declared
  under `linters.settings.depguard.rules`, and that a changed rule is a change to the protected
  config. A golangci-lint config without Go gets no row. `init` leaves the config as it was.
- A Cargo root with `deny.toml` at the root gets a `cargo-deny` row (#836), phase `exec`
  (`cargo metadata` runs the `rustc` wrapper Cargo's config names), right after `cargo-test`:
  `cargo deny --locked --config deny.toml check`, every check with the repository's own config.
  Its `fix` names the install
  (``install cargo-deny with `cargo install --locked cargo-deny@<version>` on every machine and runner that runs the gate (no file of the repository pins it)``),
  that it needs the network and a committed `Cargo.lock` that matches `Cargo.toml`, and that a
  finding is fixed in `Cargo.toml` and `Cargo.lock` or admitted in the protected `deny.toml`. A
  `.deny.toml` gets no row. `init` leaves `deny.toml` as it was.
- A Composer root with `deptrac.yaml` at the root gets a `deptrac` row (#840), phase `exec`
  (`vendor/bin/deptrac` loads the project's Composer autoloader), right after `phpunit`:
  `vendor/bin/deptrac analyse --config-file=deptrac.yaml --no-cache --no-progress`, the
  repository's own layers without deptrac's cache. Its `fix` names the install
  (``install deptrac with `composer require --dev deptrac/deptrac` (pinned in `composer.lock`)``),
  that a dependency across a layer is fixed at the class that depends, and that a changed layer,
  ruleset or skipped violation is a change to the protected `deptrac.yaml`. A `deptrac.yml` or
  `deptrac.php` gets no row. `init` leaves `deptrac.yaml` as it was.
- A folder with no manifest at all is refused with the detection's line, which names every
  manifest init sets up:
  `init: no manifest init knows at the root: init reads package.json, pom.xml, …; run it in the folder that holds one`.
- A second run on the result changes nothing and reports `0 created, 0 updated`; a later run with
  one more harness creates only that harness's file and adds the harness to the manifest.
- The next steps name real commands: on a root with `package.json` the install of ESLint and the
  plugin `eslint-plugin-aletha@<CLI version>` (the written ratchet config still imports
  `import aletha from "eslint-plugin-aletha"`; no written file names the workspace package
  `@aletha/eslint-plugin`), and each lint preset's linter, with the command that creates the
  baseline (`ratchetCommands`' `init`, over ESLint and every step), left out once
  `.aletha/baseline.json` exists. An older plugin declaration in `package.json` gets an explicit
  update to that version, even when the baseline exists;
  `verify lint` with `--require-verified` for the first `verify-<app>` skill by folder name under
  `.agents/skills/` (real folders only), or instructions to run `create-verification-skill` when
  none is found or the folder cannot be listed; without a harness, `init --harness`; without
  GitHub Actions, `gate workflow` with the command lines to
  pass and, on a root with build tools, `--root .`; with GitHub Actions and without
  `.github/workflows/aletha-metrics.yml`, `metrics workflow` for the daily metrics (#1210; a second
  workflow `init` does not write); `git add` with the written paths; `gate run`.
- It installs nothing and changes no manifest and no lockfile.

## How to get to it (user POV)

In the repository's root run `aletha init`; from elsewhere `aletha init --root path/to/repo`. During
development the command is `node packages/cli/src/bin.ts init`. A user sees the detection, the
report and the next steps, or the `init:` lines that say why nothing was written.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs init`. For each reference fixture
(`vite-react`, `next`, `electron`) it makes a temp git repository with one commit and
`refs/remotes/origin/main` at it, copied without install and build output, and runs `init` with all
four harnesses and this checkout's CLI as `--cli`; every command there runs with pnpm's
install-before-run off. It asserts the detection lines, the fifteen `created:` lines (sixteen on `electron`, with
`.aletha/ratchet/dependency-cruiser.cjs`) and the counts,
the link, that no workflow and no install appeared, the plugin pin at the CLI's version, the ratchet config's first line
`import aletha from "eslint-plugin-aletha";`, that `AGENTS.md` names the ratchet's `update` and
`admit` commands and the paths an admission needs, `policy check` and `skills lint` on what was
written, `.aletha/installed.json` with the run's inputs and, for each file of the two skills,
the policy, the gate config, the ratchet config, the pull-request template and `AGENTS.md`, the SHA-256 of the file on disk
and no other entry, `gate run --only skills,corrections,rule-table` green, `--only rule-table` red with
``**none** `gate:evidence` `` once that row is taken out of the gate config, and `--only feature-map` red with the row's own
fix. After a copy of `fixtures/verify-skill/verify-ok` is committed under `.agents/skills/`, the
rows `feature-map` and `map-drift` are green. The stop command read from the written
`.claude/settings.json`, run through the shell with `{}` on stdin, prints nothing on `main` and on a
ticket branch (the prefix read from the written policy, issue 1) Claude Code's block verdict whose
report names `ratchet` and `evidence` red. The static rows of the written gate config have exactly
the groups above. Both hook files hold the stop and the edit command (`.claude/settings.json`
`Stop` and `PostToolUse` with matcher and timeout, the omp module's `STOP_COMMAND` and
`EDIT_COMMAND` lines and its `tool_result` handler), and the written Claude Code edit command, run
with a `PostToolUse` payload for `package.json`, exits 0 without output: the `ratchet` row's
`edit` leaves out a file its config does not judge. Both hook files hold the start hook too: in
`.claude/settings.json` a `SessionStart` group without a matcher, timeout 30, running
`<cli> hook start --harness claude`, and in the omp module the `START_COMMAND` line and its
`session_start` and `session_switch` handlers. The rows of the written `.aletha/gate.json`
with an `edit` are exactly `ratchet`, and its `edit` runs `ratchet check --files`. A second `init` reports `0 created, 0 updated, 15 kept` (16 on `electron`) and leaves the
work tree without a difference. With the Angular reference manifest, check the Angular preset,
the inline processor, the HTML entry and edit filter, and both template packages in the install
step. With the Vue reference and `init/detect/nuxt` manifests, check the stack line, the
`vue-eslint-parser` install step and import, the Vue preset, `.vue` glob and edit filter.
In fresh copies of `vite-react`, add `solid-js`, then in another
copy also `next` and `electron`. The driver checks the stack line and facts in `init detect`
and `init`, and every preset in the written ratchet config: `node, react, solid, test` and
`node, react, electron, solid, test`, respectively. Then on `next` with an `AGENTS.md`, the hook file of
`fixtures/init/hooks/` and an empty workflow file: `AGENTS.md` is kept with the text to add, the
hook file is `updated` and holds both stop hooks, its `PreToolUse` group and the edit hook, and
the written workflow equals the output of
`gate workflow` for the same command lines, and the next steps name `metrics workflow`. Its `.aletha/installed.json` records the harness
`claude` and has no entry for the kept `AGENTS.md`; a run with `--harness claude,cursor` reports
`created: .cursor/hooks.json`, `updated: .aletha/installed.json`, and the manifest gains
`cursor` and no entry; a manifest that is not JSON, and one with a hash `md5:0`, each stop the
run with `init: .aletha/installed.json: <issue>; correct the file or move it away, then run again`
and `init: nothing was written`, every path as it was. On `next` with a `docs/PULL_REQUEST_TEMPLATE.md`
that template is `kept`, unchanged and the only one, and a next step names `evidence summary`. Last
the refusals: a `.claude` that is a symlink to a
folder elsewhere together with a `.cursor/hooks.json` holding `[]` (every line, and both folders
as they were), an empty folder (the line naming every manifest), a run without `--repo` and
without a remote, and the same run after `git remote add origin`. Then, in a copy of
`fixtures/init/detect/cargo/` with a `Cargo.lock` and an empty `.github/workflows/ci.yml`: with
`--repo crate` the six detection lines, the `--repo` refusal and `nothing was written`, every path
as it was; without `--cli` and with the harnesses claude, codex and omp the fifteen `created:`
lines (`.aletha/ratchet/clippy.toml` after the corrections file), the counts and the
`hooks: claude: stop hook …; no edit hook` and
`hooks: omp: stop hook …; no edit hook` lines, the gate rows `cargo-test=cargo test --locked`,
`ratchet-exec=` with the clippy step above (`--locked`) and `ratchet check` over its log, without
`phase` and with a fix naming the install, `ratchet=` with the `aletha-rules` step run by
`npx --yes aletha@<version>`, both admitting on
`.aletha/ratchet ':(glob)**/Cargo.toml' .cargo/config.toml rust-toolchain.toml rust-toolchain .aletha/gate.json`,
`skills`, `corrections`, `rule-table`, `feature-map`, `map-drift`, `evidence`, the config holding the four thresholds, no
ESLint config, a workflow with the
`actions-rust-lang/setup-rust-toolchain` step and the step `Install pr/ (cargo)` running
`cargo fetch --locked`, no npm install and no `corepack`, equal to the output of
`gate workflow --cli … --root .` in that folder, `npx --yes aletha@<version> hook stop --harness claude`
in `.claude/settings.json` (`<version>` from `packages/cli/package.json`) and no `hook edit`,
no `EDIT_COMMAND`, `hook edit` or `tool_result` in `.omp/hooks/pre/aletha.ts`, the same start
hook with that pinned line in both files, the manifest's `inputs.cli` that line, no `eslint` in
the next steps and the `AGENTS.md`, the first next step installing clippy with the
`rust-toolchain.toml` and `cargo install --locked clippy-sarif@<version>` before the baseline
command over the clippy and `aletha-rules` steps, ``- After upgrading clippy or aletha or turning a rule on in `.aletha/ratchet/clippy.toml`,``
and the admission paths ending `` `.aletha/gate.json`; `` in the text, `gate run --only skills,corrections`
green, the manifest with the workflow's and the clippy config's entries, and a second run with `15 kept`. Last, in
a copy of `fixtures/init/detect/mixed/pom.xml` alone: the Checkstyle config, baseline step
without an install, `maven-verify`, `ratchet-exec` running the pinned plugins and `ratchet`
running only Aletha's own rules. Then a root with `build.gradle`, once without and once with
`gradlew`: both init scripts and the config, the baseline step without an install,
`gradle-check`, `ratchet-exec` with both init scripts, and `build.gradle` as it was; and a root
with Maven and Gradle, whose `ratchet-exec` runs Maven alone. The drive needs neither Maven nor
Gradle. `packages/cli/src/init/lint-presets.test.ts` judges logs both build tools really wrote
(`fixtures/sarif/checkstyle/`, `checkstyle-gradle/` and `spotbugs/`) and checks that a failed
wrapper, a missing report, a source filter, a skipped goal or a changed config stops the row,
for Checkstyle on Maven also in a symlinked working directory. The drive `reference-spring` runs
Maven's steps for real. In copies of `fixtures/init/detect/mixed/`
(`package.json`, `package-lock.json`, `pom.xml`): the rows of the written `.aletha/gate.json` up to
`ratchet` are `maven-verify=mvn -B verify`, `ratchet-exec` and `ratchet (static)`; with `mvnw` and a `test` script
added, `test=npm run test`, `maven-verify=./mvnw -B verify`, `ratchet-exec` using `./mvnw`, `ratchet (static)`; with
`pyproject.toml`, `uv.lock` and `poetry.lock` added, exit 0, the next step naming
`uv.lock (uv) and poetry.lock (poetry)` and both candidate `pytest` rows, and only `maven-verify`
and `ratchet-exec` before `ratchet`; with an empty `.github/workflows/ci.yml` added, a written workflow whose `judge`
runs `actions/setup-node`, `actions/setup-java`, then `Install base/` and `Install pr/`, equal to
the output of `gate workflow --cli … --install 'npm ci --ignore-scripts' --root .` there.
The copy with `mvnw` declares an older plugin in `devDependencies`. The drive checks that `init`
asks for the update to the CLI's version both before and after `.aletha/baseline.json` exists
and leaves `package.json` byte for byte. Then a copy of the Cargo fixture with `Cargo.lock` and
no GitHub Actions: no workflow, and the next step
`<cli> gate workflow --cli '<cli>' --root .`. Then a uv root (`pyproject.toml`, `uv.lock`, no
`package.json`) with the harness codex: `build tools: uv (uv.lock)`, `created: .aletha/ratchet/ruff.toml`
between the corrections file and `AGENTS.md`, eleven `created:` lines, the config holding
`respect-gitignore = false`, the `exclude` and `extend-exclude` lines, the select line and the four limits, the
rows `pytest=uv run pytest` and `ratchet (static)`, the `ratchet` row starting with the ruff step
above, then the `aletha-rules` step, judging `.aletha/.cache/ratchet-ruff/*.sarif` and
`.aletha/.cache/ratchet-aletha-rules/*.sarif`, admitting only on
`.aletha/ratchet pyproject.toml uv.lock .aletha/gate.json`, its fix naming ruff's install with `uv add --dev ruff`,
without `edit`, the manifest with the config's entry, the next step installing ruff with
`uv add --dev ruff` before the baseline command over both steps, the gate step naming `ratchet` red, an
`AGENTS.md` naming `.aletha/ratchet/`, `pyproject.toml`, `uv.lock` and `.aletha/gate.json` and no ESLint, and a
second run with `11 kept`. Last, the mixed fixture with `pyproject.toml` and `uv.lock`: all three
configs created, the next step installing ESLint's packages and ruff, the rows
`maven-verify`, `pytest`, `ratchet-exec`, `ratchet (static)`, one `ratchet` row running ESLint, then ruff, with
ESLint's `edit`. The drive installs no ruff; `packages/cli/src/init/lint-presets.test.ts` judges
logs ruff wrote (`fixtures/sarif/ruff/`). Then a Go root, once with `go.mod` alone and once with
`go.work` alone (harness codex): `build tools: go (go.mod)` (or `go.work`),
`created: .aletha/ratchet/.golangci.yml` between the corrections file and `AGENTS.md`, the
config holding `version: "2"`, the thresholds, `godox`'s keywords, `require-specific: true`,
`generated: disable`, both exclusion paths and the lifted caps, the rows `go-test=go test ./...`
and `ratchet (static)`, the `ratchet` row
starting with the golangci-lint step above, then the `aletha-rules` step, judging
`.aletha/.cache/ratchet-golangci-lint/*.sarif` and `.aletha/.cache/ratchet-aletha-rules/*.sarif`,
admitting only on `.aletha/ratchet go.mod go.sum .aletha/gate.json`, without `edit`, and its fix and the baseline
next step (over both steps) naming the `go get -tool` install. The drive installs no Go;
`packages/cli/src/init/lint-presets.test.ts` judges logs golangci-lint wrote
(`fixtures/sarif/golangci-lint/`). Between the mixed Python root and the Go roots, eight roots
with the harness codex: a uv root with `.mypy.ini` (rows `pytest=uv run pytest`,
`mypy=uv run --no-sync mypy --no-incremental .`, `ratchet (static)`), a pip root with
`requirements.txt`, `mypy.ini` and `.importlinter` (`pytest=python -m pytest`,
`mypy=python -I -m mypy --no-incremental .`,
`import-linter=python -I -c "import sys; from importlinter.cli import lint_imports_command; sys.exit(lint_imports_command())" --config .importlinter --no-cache`,
`ratchet (static)`), a Poetry
root with `.importlinter` (`pytest=poetry run pytest`,
`import-linter=poetry run lint-imports --config .importlinter --no-cache`, `ratchet (static)`),
each `mypy` and `import-linter` row without `phase` and its fix naming the install, a uv root
whose `pyproject.toml` holds only `[tool.mypy]` and `[tool.importlinter]` (`pytest=uv run pytest`,
`ratchet (static)`, no `mypy`, no `import-linter`), a Go root with `go.mod` and `.golangci.yml`
(`go-test=go test ./...`,
`depguard=packages=$(go list -mod=readonly -deps -f '{{if .Module}}{{if .Module.Main}}{{.Dir}}{{end}}{{end}}' ./...) && go run -mod=readonly github.com/golangci/golangci-lint/v2/cmd/golangci-lint run --enable-only depguard --issues-exit-code 1 $packages`,
`ratchet (static)`), its `depguard` row without `phase` and its fix naming the `go get -tool`
install, a uv root with `.golangci.yml` (`pytest=uv run pytest`, `ratchet (static)`, no
`depguard`), a Cargo root with `Cargo.lock` and `deny.toml` (`cargo-test=cargo test --locked`,
`cargo-deny=cargo deny --locked --config deny.toml check`, `ratchet-exec=` with the `--locked`
clippy step, `ratchet (static)`), its `cargo-deny`
row without `phase` and its fix naming the `cargo install` install, a Cargo root with
`.deny.toml` (`cargo-test=cargo test`, `ratchet-exec=` with the clippy step without `--locked`,
`ratchet (static)`, no `cargo-deny`), a Composer root with `composer.lock` and `deptrac.yaml`
(`phpunit=vendor/bin/phpunit`,
`deptrac=vendor/bin/deptrac analyse --config-file=deptrac.yaml --no-cache --no-progress`,
`ratchet-exec=` with the PHPMD step, `ratchet (static)`), its `deptrac` row without `phase` and
its fix naming the `composer require` install, and a Composer root with `deptrac.yml` and
`deptrac.php` (`phpunit=vendor/bin/phpunit`, `ratchet-exec=` with the PHPMD step,
`ratchet (static)`, no `deptrac`). Then a Composer root with `composer.lock`: the output names
`build tools: composer (composer.json)`, `created: .aletha/ratchet/phpmd.yml` after the
corrections file, and as first next step the PHPMD install before the baseline command over the
PHPMD and `aletha-rules` steps; the ruleset holds the four rules with their `maximum`; the rows
are `phpunit=vendor/bin/phpunit`, `ratchet-exec=` with the PHPMD step and `ratchet check`
admitting on `.aletha/ratchet composer.json composer.lock .aletha/gate.json`, and
`ratchet (static)`; the `ratchet-exec` row has no `phase` and its fix names the install; the
`ratchet` row runs no PHPMD and admits on the same paths. The drive installs neither mypy,
import-linter, Go, cargo-deny, deptrac, clippy, clippy-sarif nor PHPMD;
`packages/cli/src/init/lint-presets.test.ts` judges logs clippy-sarif wrote
(`fixtures/sarif/clippy/`), `lint-presets-php.test.ts` beside it logs PHPMD wrote
(`fixtures/sarif/phpmd/`), and both run the planned `ratchet-exec` rows with a `cargo` that fails to compile and a `vendor/bin/phpmd` that exits 3 on
a parse error.

## Gotchas

- What a templated path renders, independent of what is there, and the merge of a hook file live
  in `packages/cli/src/init/setup/render.ts`, which `aletha update` uses too (feature map
  `update`): a change there changes what both commands write or compare, so drive both. The
  `update` command itself is registered next to `init` in `packages/cli/src/init/index.ts`.
- The reference fixtures have none of the scripts `lint`, `typecheck` and `test`, so their planned
  gate has no script row; the script rows are asserted in `packages/cli/src/init/setup/run.test.ts`
  with the fixture `fixtures/init/hooks/`.
- The stop hook on the ticket branch runs the whole planned gate. `ratchet` is red there because
  `pnpm exec eslint` finds no ESLint in a repository without an install; that is the state right
  after `init`, and the row's fix says so.
- The transcript shows this checkout's path to the CLI as `<BIN>`; the driver replaces it wherever
  it appears, also inside the hook's JSON verdict and the workflow text.
- A symlinked `.github` is not refused: the detection follows no link, sees no CI behind it, and
  no workflow and no pull-request template is planned. The test `refusals.test.ts` asserts that nothing is written through it.
- A write that fails after others succeeded cannot be driven from outside; `refusals.test.ts` calls
  `applyPlan` with a link put at a planned path and asserts the exclusive create.
- From the vendored bundle `init` stops at the generator skill with the refusal of
  `verify install` (the bundle carries no template, #30); the drive runs the CLI from sources.
- The fixture `fixtures/init/hooks/` holds no file named `AGENTS.md` (protected at any depth in
  this repo); the driver and the tests write that file at run time.
- The ratchet config `init` writes has no size or complexity thresholds, only the plugin's
  presets: the edit hook reports a new violation of a preset rule, and a complexity violation
  only after the repository adds a threshold. `packages/cli/src/init/setup/run.test.ts` adds one,
  links ESLint and the plugin, creates the baseline and asserts the findings of the written
  `PostToolUse` command; the drive has no install, so it edits only `package.json`.
