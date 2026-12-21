/**
 * The lint preset of each build tool of `BUILD_TOOLS` (`init-detect.ts`) that has one: the SARIF
 * steps `aletha init` adds to the ratchet (`init-sarif-step.ts`) and the linter config it writes
 * under `.aletha/ratchet/`, holding the ratchet's thresholds (docs/architecture/ratchet.md). A tool
 * without a row gets no step. See docs/architecture/init-gate.md, "Lint presets of the build tools".
 */
import type { BuildToolName } from "./init-detect.ts";
import { RATCHET_IGNORED_FOLDERS } from "./init-gate.ts";
import { REPORTS } from "./init-sarif-step.ts";
import type { SarifStep } from "./init-sarif-step.ts";

/** A file `init` writes for a preset: its path below the root and its text. */
export interface LintConfigFile {
  readonly path: string;
  readonly text: string;
}

/**
 * A preset's SARIF step, whose `install` says how the repository adds the linter at a pinned
 * version (the baseline next step and the ratchet row's `fix` name it; `init` installs nothing).
 */
export type LintStep = SarifStep & { readonly install: string };

/** Steps resolved by the build tool itself, like Maven plugins, need no `install`. */
export interface LintPreset {
  readonly steps: readonly SarifStep[];
  readonly config: LintConfigFile;
}

/**
 * A row of `LINT_PRESET_ROWS`: a step and its config; the step's `run` when the root has `entry`
 * instead, as `BUILD_TOOL_ROWS` chooses a build tool's row (`Cargo.lock`: `--locked`); and `also`,
 * a further step the root gets when it has one of `entries`: the config of a linter the repository
 * configures itself, which `init` cannot write.
 */
export interface LintPresetRow {
  readonly step: SarifStep;
  readonly config: LintConfigFile;
  readonly instead?: readonly [entry: string, run: string];
  readonly also?: { readonly entries: readonly string[]; readonly step: SarifStep };
}

/** A TOML array of strings. */
function tomlList(values: readonly string[]): string {
  return `[${values.map((value) => JSON.stringify(value)).join(", ")}]`;
}

/**
 * Ruff 0.17.6's default `exclude` (`--show-settings`) without `dist`: environments, caches and
 * dependency folders, `node_modules` among them, skipped at any depth. `aletha rules` skips the
 * same.
 */
export const ANY_DEPTH_FOLDERS: readonly string[] = [
  ".bzr",
  ".direnv",
  ".eggs",
  ".git",
  ".git-rewrite",
  ".hg",
  ".ipynb_checkpoints",
  ".mypy_cache",
  ".nox",
  ".pants.d",
  ".pyenv",
  ".pytest_cache",
  ".pytype",
  ".ruff_cache",
  ".svn",
  ".tox",
  ".venv",
  ".vscode",
  "__pypackages__",
  "_build",
  "buck-out",
  "node_modules",
  "site-packages",
  "venv",
];

const RUFF_EXCLUDE = tomlList(ANY_DEPTH_FOLDERS);

/**
 * The folders the presets skip at the root only: those the ESLint ratchet skips but
 * `node_modules`, which they skip at any depth, and `.aletha`. A tracked package may well be named
 * `build` or `out` (`src/build`, `internal/build`), while build output sits at the root.
 * `aletha rules` skips the same.
 */
export const ROOT_ONLY_FOLDERS: readonly string[] = [
  ...RATCHET_IGNORED_FOLDERS.filter((folder) => folder !== "node_modules"),
  ".aletha",
];

/**
 * `ROOT_ONLY_FOLDERS` for ruff, which reads a pattern with a slash as a path below the working
 * directory (the root, as `--config` resolves it) and a bare name at any depth; a Python build
 * output folder such as the `build/lib` an in-tree `pip install .` leaves sits at the root.
 */
const RUFF_EXTEND_EXCLUDE = tomlList(ROOT_ONLY_FOLDERS.map((folder) => `./${folder}`));

/**
 * Ruff's config: only the threshold rules, each with the ratchet's limit. `PLR1702` is a preview
 * rule; `explicit-preview-rules` keeps `preview` from enabling any rule not selected by its code.
 * `respect-gitignore = false`: a `.gitignore` or `.ignore` line, which no policy protects, cannot
 * hide a tracked file. `exclude` replaces ruff's default, which skips `dist` at any depth, and
 * `extend-exclude` skips the build output folders at the root, so a local baseline holds no count
 * CI never sees.
 */
const RUFF_CONFIG: LintConfigFile = {
  path: ".aletha/ratchet/ruff.toml",
  text: [
    "# Written by aletha init: the ratchet's thresholds for ruff. max-statements stands for 60 lines",
    "# per function (ruff counts statements); ruff has no rule for the 400 lines per file.",
    "respect-gitignore = false",
    `exclude = ${RUFF_EXCLUDE}`,
    `extend-exclude = ${RUFF_EXTEND_EXCLUDE}`,
    "",
    "[lint]",
    'select = ["C901", "PLR0913", "PLR0915", "PLR1702"]',
    "preview = true",
    "explicit-preview-rules = true",
    "",
    "[lint.mccabe]",
    "max-complexity = 10",
    "",
    "[lint.pylint]",
    "max-args = 4",
    "max-nested-blocks = 3",
    "max-statements = 60",
    "",
  ].join("\n"),
};

/**
 * Ruff run by `command` from the repository's environment, which nothing here builds or installs:
 * `--config` replaces every config ruff would discover, `--ignore-noqa` makes no suppression
 * comment hide a finding, and `--exit-zero` passes findings on with exit 0, while a crash or a
 * config ruff cannot read still exits non-zero. The version `install` pins shows in
 * `pyproject.toml` or in the tool's file of `admission`, so an upgrade changes an admission path.
 */
function ruff(command: string, admission: string, install: string): LintPresetRow {
  const options = `--config ${RUFF_CONFIG.path} --ignore-noqa --output-format sarif`;
  return {
    step: {
      id: "ruff",
      run: `${command} check ${options} --output-file ${REPORTS}ruff.sarif --exit-zero .`,
      phase: "static",
      admission: ["pyproject.toml", admission],
      install,
    },
    config: RUFF_CONFIG,
  };
}

/**
 * The folders golangci-lint's findings are dropped in, as regular expressions on the path below
 * the root: `node_modules` at any depth and `ROOT_ONLY_FOLDERS` at the root, since Go writes no
 * `.go` file into a build output folder. A pattern with a backslash is single-quoted, where YAML
 * reads it as written; the other double-quoted, as Prettier writes it.
 */
const GOLANGCI_EXCLUDED = [
  "(^|/)node_modules/",
  `^(${ROOT_ONLY_FOLDERS.map((folder) => folder.replaceAll(".", "\\.")).join("|")})/`,
].map((pattern) => `      - ${pattern.includes("\\") ? `'${pattern}'` : `"${pattern}"`}`);

/**
 * golangci-lint's config: its standard linters, the threshold linters with the ratchet's limits,
 * and every finding reported. `relative-path-mode: wd` makes paths, the log's among them, relative
 * to the root, not to this file's folder. `godox` and `nolintlint` count the comments that hide
 * findings and that golangci-lint and revive obey with no switch to turn them off (`//nolint`,
 * also as `///nolint`, `//revive:disable`, a generated-code header, also inside a block comment),
 * so adding one is a new finding; `generated: disable` keeps a generated-code header from hiding a
 * file from the other linters. The issue caps (50 per linter, 3 per text) and `uniq-by-line` (one
 * finding per line) would drop findings.
 */
const GOLANGCI_CONFIG: LintConfigFile = {
  path: ".aletha/ratchet/.golangci.yml",
  text: [
    "# Written by aletha init: the ratchet's thresholds for golangci-lint, next to its standard",
    "# linters. godox and nolintlint count each //nolint, //revive:disable and generated-code",
    "# header: golangci-lint and revive obey them, and nothing turns that off.",
    'version: "2"',
    "run:",
    "  relative-path-mode: wd",
    "  tests: true",
    "linters:",
    "  default: standard",
    "  enable: [cyclop, funlen, revive, godox, nolintlint]",
    "  settings:",
    "    cyclop:",
    "      max-complexity: 10",
    "    funlen:",
    "      lines: 60",
    "      statements: -1",
    "      ignore-comments: true",
    "    revive:",
    "      rules:",
    "        - name: argument-limit",
    "          arguments: [4]",
    "        - name: max-control-nesting",
    "          arguments: [3]",
    "        - name: file-length-limit",
    "          arguments: [{ max: 400, skipComments: true, skipBlankLines: true }]",
    "    godox:",
    '      keywords: ["nolint", "/nolint", "revive:disable", "Code generated", "// Code generated"]',
    "    nolintlint:",
    "      require-specific: true",
    "      allow-unused: true",
    "  exclusions:",
    "    generated: disable",
    "    paths:",
    ...GOLANGCI_EXCLUDED,
    "issues:",
    "  max-issues-per-linter: 0",
    "  max-same-issues: 0",
    "  uniq-by-line: false",
    "",
  ].join("\n"),
};

/**
 * The folder of every package of the main module that `./...` reaches through its imports: Go's
 * `./...` skips folders named `testdata` or starting with `.` or `_`, yet a package there that the
 * module imports is built into it. Standard library and dependencies have no main module.
 */
const MODULE_PACKAGES = `go list -mod=readonly -deps -f '{{if .Module}}{{if .Module.Main}}{{.Dir}}{{end}}{{end}}' ./...`;

/**
 * golangci-lint built from the module cache at the version the module's `tool` directive pins in
 * `go.mod` and `go.sum`, run with `args` over the folders of `MODULE_PACKAGES`: `go run
 * -mod=readonly` ignores a `vendor/` folder, which `go tool` would build from, and whose files no
 * policy protects; `MODULE_PACKAGES` must list the folders first (`&&`: a `go list` that fails ends
 * the step). A missing tool, a config it cannot read or a folder it cannot find exits non-zero.
 * Loading the packages runs no code of the module: `go list` compiles cgo preambles but runs
 * neither tests nor `go generate`. The config decides the rest: one of the repository's own can
 * name `goplugin` custom linters, which golangci-lint opens (and so runs) on every run.
 */
export const golangciLintRun = (args: string): string =>
  [
    `packages=$(${MODULE_PACKAGES}) &&`,
    "go run -mod=readonly github.com/golangci/golangci-lint/v2/cmd/golangci-lint run",
    args,
    "$packages",
  ].join(" ");

/** The install that pins golangci-lint in `go.mod` and `go.sum` (a `tool` directive). */
export const GOLANGCI_LINT_INSTALL =
  "`go get -tool github.com/golangci/golangci-lint/v2/cmd/golangci-lint@<version>`";

/**
 * golangci-lint with the ratchet's config: `--config` replaces every config golangci-lint would
 * discover, so no config of the repository loads a plugin, and the phase is `static`;
 * `--issues-exit-code 0` passes findings on with exit 0.
 */
const GOLANGCI_LINT: LintPresetRow = {
  step: {
    id: "golangci-lint",
    run: golangciLintRun(
      [
        `--config ${GOLANGCI_CONFIG.path} --output.text.path stderr`,
        `--output.sarif.path ${REPORTS}golangci-lint.sarif --issues-exit-code 0`,
      ].join(" "),
    ),
    phase: "static",
    admission: ["go.mod", "go.sum"],
    install: GOLANGCI_LINT_INSTALL,
  },
  config: GOLANGCI_CONFIG,
};

/**
 * clippy's config: the four thresholds clippy has. `excessive-nesting-threshold` counts every
 * block, a function's body and each `impl` and `mod` block around it among them, and reports the
 * block one deeper than the threshold: at 4 a free function nests three blocks, as `max-depth` 3
 * allows, a method in an `impl` two.
 */
const CLIPPY_CONFIG: LintConfigFile = {
  path: ".aletha/ratchet/clippy.toml",
  text: [
    "# Written by aletha init: the ratchet's thresholds for clippy. cognitive-complexity stands for",
    "# complexity 10; excessive-nesting counts the function's body and each impl and mod block, so 4",
    "# lets a free function nest three blocks. clippy has no lint for the 400 lines per file.",
    "cognitive-complexity-threshold = 10",
    "too-many-arguments-threshold = 4",
    "too-many-lines-threshold = 60",
    "excessive-nesting-threshold = 4",
    "",
  ].join("\n"),
};

/** The lints that hold the thresholds of `CLIPPY_CONFIG`. */
const CLIPPY_LINTS = [
  "cognitive_complexity",
  "too_many_arguments",
  "too_many_lines",
  "excessive_nesting",
];

/**
 * `cargo clippy` over every target of every workspace member, with `CLIPPY_CONF_DIR` at the
 * config's folder, which clippy reads before any `clippy.toml` or `.clippy.toml` of a crate. Each
 * threshold lint is forced to a warning (`--force-warn`), which no `#[allow]`, `#[expect]` or
 * `[lints]` table lowers, and `--cap-lints warn` makes every denied lint (clippy's `correctness`
 * group, a `#![deny(warnings)]`) a warning the ratchet counts, not a failed build. The JSON
 * messages go into a file, then `&&` clippy-sarif converts them: a crate that does not compile
 * exits 101 and ends the step before a log exists (a pipe would pass on clippy-sarif's exit
 * instead). Phase `exec`: build scripts and proc macros run.
 */
function clippyRun(cargo: string): string {
  const folder = CLIPPY_CONFIG.path.slice(0, CLIPPY_CONFIG.path.lastIndexOf("/"));
  const lints = CLIPPY_LINTS.map((lint) => `--force-warn clippy::${lint}`).join(" ");
  return [
    `CLIPPY_CONF_DIR=${folder} ${cargo} --workspace --all-targets --message-format=json`,
    `-- --cap-lints warn ${lints} > ${REPORTS}clippy.json`,
    `&& clippy-sarif --input ${REPORTS}clippy.json --output ${REPORTS}clippy.sarif`,
  ].join(" ");
}

/**
 * clippy at the version the toolchain file pins, and clippy-sarif, which no file of the
 * repository pins. Admission: the toolchain files, every `Cargo.toml` (the `[lints]` table of the
 * root and of each workspace member turns lints on) and Cargo's config (its `rustflags`).
 */
const CLIPPY: LintPresetRow = {
  step: {
    id: "clippy",
    run: clippyRun("cargo clippy"),
    phase: "exec",
    admission: ["**/Cargo.toml", ".cargo/config.toml", "rust-toolchain.toml", "rust-toolchain"],
    install:
      'a `rust-toolchain.toml` that pins the toolchain with clippy (`channel = "<version>"`, `components = ["clippy"]`) and `cargo install --locked clippy-sarif@<version>` on every machine and runner that runs the gate (no file of the repository pins clippy-sarif)',
  },
  config: CLIPPY_CONFIG,
  instead: ["Cargo.lock", clippyRun("cargo clippy --locked")],
};

/**
 * PHPMD 3's ruleset: the four thresholds PHPMD has, each a `maximum` it reports above. With
 * `ignore-whitespace` both length rules count PDepend's executable lines, without blank and
 * comment lines: a method's from its opening brace to its closing one, a class's as the sum of its
 * methods' (properties, constants and signatures do not count). PHPMD has no rule for nesting
 * depth and none for a file's length.
 */
const PHPMD_CONFIG: LintConfigFile = {
  path: ".aletha/ratchet/phpmd.yml",
  text: [
    "# Written by aletha init: the ratchet's thresholds for PHPMD 3, each the largest value that",
    "# passes. The length rules count lines without blank and comment lines, a class the lines of",
    "# its methods. PHPMD has no rule for nesting depth and none for the 400 lines per file.",
    "rules:",
    "  - ref: rulesets/codesize.xml/CyclomaticComplexity",
    "    properties:",
    "      maximum: 10",
    "  - ref: rulesets/codesize.xml/ExcessiveParameterList",
    "    properties:",
    "      maximum: 4",
    "  - ref: rulesets/codesize.xml/ExcessiveMethodLength",
    "    properties:",
    "      maximum: 60",
    "      ignore-whitespace: true",
    "  - ref: rulesets/codesize.xml/ExcessiveClassLength",
    "    properties:",
    "      maximum: 400",
    "      ignore-whitespace: true",
    "",
  ].join("\n"),
};

/**
 * The path segments below which PDepend, which parses the files for PHPMD, skips every file: its
 * built-in exclude patterns match the start of any segment of a file's absolute path, in any case.
 */
const PDEPEND_SKIPPED = String.raw`/(\.git|\.svn|cvs|\.bzr|\.hg|sccs)`;

/**
 * The folders PHPMD skips: `node_modules` at any depth, Composer's `vendor/` and
 * `ROOT_ONLY_FOLDERS` at the root only. PHPMD matches a pattern against the start of each segment
 * of a file's path and against its absolute path, so a pattern below `$root` names one folder.
 */
const PHPMD_EXCLUDES = [
  "node_modules/*",
  ...["vendor", ...ROOT_ONLY_FOLDERS].map((f) => `$root/${f}/*`),
]
  .map((pattern) => `--exclude "${pattern}"`)
  .join(" ");

/**
 * `vendor/bin/phpmd` over the whole root, run from the ruleset's folder: PDepend reads a
 * `pdepend.yml` or `pdepend.yml.dist` of the working directory (its cache, code it imports), and
 * no policy protects one at the root, while `.aletha/ratchet/` is protected. `--ruleset` replaces
 * the `phpmd.yml`, `phpmd.xml.dist` and the like PHPMD would read, `--strict` reports what a
 * `@SuppressWarnings` annotation or `#[SuppressWarnings]` attribute hides, and
 * `--ignore-violations-on-exit` passes findings on with exit 0, while a file PDepend cannot parse
 * exits 3, its error printed from the text report, and a missing PHPMD, PHPMD 2 (no `analyze`
 * command) or a ruleset it cannot read exit non-zero too. A root below a folder PDepend skips
 * (`PDEPEND_SKIPPED`) would be analysed as empty, so it ends the step. `GITHUB_ACTIONS=false`:
 * on Actions PHPMD would add an annotation per finding, the baseline's among them.
 */
function phpmdRun(): string {
  const folder = PHPMD_CONFIG.path.slice(0, PHPMD_CONFIG.path.lastIndexOf("/"));
  const ruleset = PHPMD_CONFIG.path.slice(folder.length + 1);
  const report = `"$root/${REPORTS}phpmd`;
  return [
    `root=$(pwd -P) && if printf '%s' "$root" | grep -Eiq '${PDEPEND_SKIPPED}'; then`,
    `echo "phpmd would skip every file: a folder of $root starts with .git, .svn, CVS, .bzr, .hg or SCCS" >&2;`,
    `exit 1; fi && cd ${folder} && { GITHUB_ACTIONS=false "$root/vendor/bin/phpmd" analyze`,
    `--ruleset ${ruleset} --strict --quiet --ignore-violations-on-exit ${PHPMD_EXCLUDES}`,
    `--reportfile-sarif ${report}.sarif" --reportfile-text ${report}.txt" "$root"`,
    `|| { status=$?; awk 'index($0, "\\t-\\t")' ${report}.txt" >&2; exit "$status"; }; }`,
  ].join(" ");
}

/**
 * PHPMD 3 at the version `composer.lock` pins, run from `vendor/bin/`. Phase `exec`: PHPMD loads
 * the project's Composer autoloader, which runs each `autoload.files` entry of `composer.json`.
 */
const PHPMD_STEP: LintStep = {
  id: "phpmd",
  run: phpmdRun(),
  phase: "exec",
  admission: ["composer.json", "composer.lock"],
  install: "`composer require --dev phpmd/phpmd:^3` (pinned in `composer.lock`)",
};

/** The configs Psalm reads from the root, the first it finds: the repository's own, protected. */
const PSALM_CONFIGS = ["psalm.xml", "psalm.xml.dist"];

/**
 * Psalm at the version `composer.lock` pins, run from `vendor/bin/` at the root with the
 * repository's config (`PSALM_CONFIGS`: project files, error level, issue handlers, plugins, stubs).
 * `--ignore-baseline` reports what a baseline file (`errorBaseline`, at any path) would hide,
 * `--no-cache` reads no cache, which a diff run would trust for unchanged files, and
 * `--report-show-info=false` keeps the issues the config makes infos out of the log, so the log
 * holds the errors Psalm would fail on. `--output-format=count` prints one line per issue type,
 * also on GitHub Actions, where Psalm would add an annotation per error. Psalm exits 2 when it found
 * errors, which passes on, and 1 on a config it cannot read; a missing Psalm exits 127. Phase
 * `exec`: Psalm loads the project's Composer autoloader and the config's plugins.
 */
const PSALM_STEP: LintStep = {
  id: "psalm",
  run: [
    "{ vendor/bin/psalm --no-progress --no-cache --ignore-baseline --report-show-info=false",
    `--output-format=count --report=${REPORTS}psalm.sarif || [ "$?" -eq 2 ]; }`,
  ].join(" "),
  phase: "exec",
  admission: ["composer.json", "composer.lock", ...PSALM_CONFIGS],
  install: "`composer require --dev vimeo/psalm` (pinned in `composer.lock`)",
};

/** PHPMD with its ruleset, and Psalm on a root that configures it. */
const PHPMD: LintPresetRow = {
  step: PHPMD_STEP,
  config: PHPMD_CONFIG,
  also: { entries: PSALM_CONFIGS, step: PSALM_STEP },
};

/** Checkstyle counts enclosing statements of the same kind: the fourth has three ancestors. */
const CHECKSTYLE_CONFIG: LintConfigFile = {
  path: ".aletha/ratchet/checkstyle.xml",
  text: `<?xml version="1.0"?>
<!DOCTYPE module PUBLIC "-//Checkstyle//DTD Checkstyle Configuration 1.3//EN"
    "https://checkstyle.org/dtds/configuration_1_3.dtd">
<module name="Checker">
  <module name="FileLength">
    <property name="max" value="400"/>
  </module>
  <module name="TreeWalker">
    <module name="CyclomaticComplexity">
      <property name="max" value="10"/>
    </module>
    <module name="NestedIfDepth">
      <property name="max" value="2"/>
    </module>
    <module name="NestedForDepth">
      <property name="max" value="2"/>
    </module>
    <module name="NestedTryDepth">
      <property name="max" value="2"/>
    </module>
    <module name="ParameterNumber">
      <property name="max" value="4"/>
    </module>
    <module name="MethodLength">
      <property name="max" value="60"/>
      <property name="countEmpty" value="false"/>
    </module>
  </module>
</module>
`,
};

/**
 * A POM can skip Checkstyle, redirect its output or change its rules despite -D. Read Maven's
 * own configuration events, not a second output plugin (its paths can be overridden too).
 * Each coordinate must occur twice, once per goal, with exactly one fresh report. Only stdout
 * from the plugin manager is inspected; never print or persist the configuration trace.
 */
function checkstyleReports(): string {
  return [
    `set -- ${REPORTS}*.sarif && printf '%s\\n' "$trace" |`,
    `awk -v root="$(pwd -P)/" -v count="$#" '`,
    `$1 == "[DEBUG]" && $2 == "(f)" {`,
    `if ($3 == "project" && $5 == "MavenProject:") { id=$6; gsub(/:/,"@",id); seen[id]++ }`,
    `if ($3 == "configLocation") { configs++; sub(/^.*configLocation = /,"");`,
    `if ($0 != root "${CHECKSTYLE_CONFIG.path}") bad="conflicting configLocation" }`,
    `if ($3 == "includes") { patterns++; if ($5 != "**/*.java") bad="restricted includes" }`,
    `if ($3 == "sourceDirectories" || $3 == "excludes" ||`,
    `($3 == "excludeGeneratedSources" && $5 != "false")) bad="overridden source selection";`,
    `if ($3 == "skipAddSource" || $3 == "skip" || $3 == "skipExec") {`,
    `flags++; if ($5 != "false") bad="skipped goal" } }`,
    `END { for (id in seen) { modules++; file="${REPORTS}checkstyle-" id ".sarif";`,
    `if (seen[id] != 2 || (getline line < file) != 1) bad="missing report for " id; close(file) }`,
    `if (!modules || modules != count || configs != modules || patterns != modules || flags != 3*modules || bad) {`,
    `print "Checkstyle: incomplete reactor or POM override:", bad; exit 1 } }' >&2`,
  ].join(" ");
}

/**
 * The plugin has no user property for `includeTestSourceDirectory`. Add each project's test
 * source directory to its source roots for this invocation only. Single quotes leave expansion
 * to Maven: one root config and one log per reactor coordinate, even with repeated artifact ids.
 */
function checkstyleRun(maven: string): string {
  const root = "${maven.multiModuleProjectDirectory}";
  const moduleId = "${project.groupId}@${project.artifactId}@${project.version}";
  return [
    "cd -P . &&",
    `trace=$(${maven} -B -q org.codehaus.mojo:build-helper-maven-plugin:3.9.0:add-source`,
    "'-Dsources=${project.build.testSourceDirectory}'",
    "-Dorg.slf4j.simpleLogger.log.org.apache.maven.plugin.internal.DefaultMavenPluginManager=debug",
    "org.apache.maven.plugins:maven-checkstyle-plugin:3.6.0:check",
    `'-Dcheckstyle.config.location=${root}/${CHECKSTYLE_CONFIG.path}'`,
    "'-Dcheckstyle.includes=**/*.java'",
    "-Dcheckstyle.output.format=sarif -Dcheckstyle.failOnViolation=false",
    "-Dcheckstyle.consoleOutput=false -Dcheckstyle.console=false",
    "-Dcheckstyle.includeResources=false -Dcheckstyle.includeTestResources=false",
    `'-Dcheckstyle.output.file=${root}/${REPORTS}checkstyle-${moduleId}.sarif')`,
    `|| { status=$?; printf '%s\\n' "$trace" | grep '^\\[ERROR\\]' >&2; exit "$status"; };`,
    checkstyleReports(),
  ].join(" ");
}

export const LINT_PRESET_ROWS: Readonly<Partial<Record<BuildToolName, LintPresetRow>>> = {
  uv: ruff("uv run --no-sync ruff", "uv.lock", "`uv add --dev ruff`"),
  poetry: ruff("poetry run ruff", "poetry.lock", "`poetry add --group dev ruff`"),
  pip: ruff(
    "python -I -m ruff",
    "requirements.txt",
    "a pinned line `ruff==<version>` in requirements.txt, then `python -I -m pip install -r requirements.txt`",
  ),
  go: GOLANGCI_LINT,
  cargo: CLIPPY,
  composer: PHPMD,
  maven: {
    step: {
      id: "checkstyle",
      run: checkstyleRun("mvn"),
      phase: "exec",
      admission: [".aletha/gate.json", "pom.xml"],
    },
    instead: ["mvnw", checkstyleRun("./mvnw")],
    config: CHECKSTYLE_CONFIG,
  },
};

/**
 * `row` at a root whose entries are `entries`: its step, with its `instead` run when the root has
 * that entry, then its `also` step when the root has one of that step's entries.
 */
export function lintPresetAt(row: LintPresetRow, entries: readonly string[]): LintPreset {
  const { step, config, instead, also } = row;
  const chosen =
    instead === undefined || !entries.includes(instead[0]) ? step : { ...step, run: instead[1] };
  const configured = also?.entries.some((entry) => entries.includes(entry)) === true;
  return { steps: also && configured ? [chosen, also.step] : [chosen], config };
}

/** The config path of every preset, each once: the files `init` records as rendered. */
export const LINT_CONFIG_PATHS: readonly string[] = [
  ...new Set(Object.values(LINT_PRESET_ROWS).map(({ config }) => config.path)),
];
