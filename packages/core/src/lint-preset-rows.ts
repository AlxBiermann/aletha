/**
 * The lint preset of each build tool of `BUILD_TOOLS` (`init-detect.ts`) that has one: the SARIF
 * step `aletha init` adds to the ratchet (`init-sarif-step.ts`) and the linter config it writes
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
 * A build tool's lint preset: its step, whose `install` says how the repository adds the linter at
 * a pinned version (the baseline next step and the ratchet row's `fix` name it; `init` installs
 * nothing), and its config.
 */
export interface LintPreset {
  readonly step: SarifStep & { readonly install: string };
  readonly config: LintConfigFile;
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
function ruff(command: string, admission: string, install: string): LintPreset {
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
const GOLANGCI_LINT: LintPreset = {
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

export const LINT_PRESET_ROWS: Readonly<Partial<Record<BuildToolName, LintPreset>>> = {
  uv: ruff("uv run --no-sync ruff", "uv.lock", "`uv add --dev ruff`"),
  poetry: ruff("poetry run ruff", "poetry.lock", "`poetry add --group dev ruff`"),
  pip: ruff(
    "python -I -m ruff",
    "requirements.txt",
    "a pinned line `ruff==<version>` in requirements.txt, then `python -I -m pip install -r requirements.txt`",
  ),
  go: GOLANGCI_LINT,
};

/** The config path of every preset, each once: the files `init` records as rendered. */
export const LINT_CONFIG_PATHS: readonly string[] = [
  ...new Set(Object.values(LINT_PRESET_ROWS).map(({ config }) => config.path)),
];
