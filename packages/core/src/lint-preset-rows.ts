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

/** The folders ruff skips on top of its default `exclude`: those the ESLint ratchet ignores. */
const RUFF_EXCLUDED = [...RATCHET_IGNORED_FOLDERS, ".aletha"]
  .map((folder) => JSON.stringify(folder))
  .join(", ");

/**
 * Ruff's config: only the threshold rules, each with the ratchet's limit. `PLR1702` is a preview
 * rule; `explicit-preview-rules` keeps `preview` from enabling any rule not selected by its code.
 * `respect-gitignore = false`: a `.gitignore` or `.ignore` line, which no policy protects, cannot
 * hide a tracked file; ruff's default `exclude` (virtualenvs, caches, `dist`, …) still applies,
 * and `extend-exclude` skips the folders the ESLint ratchet skips, such as the `build/lib` an
 * in-tree `pip install .` leaves, so a local baseline holds no count CI never sees.
 */
const RUFF_CONFIG: LintConfigFile = {
  path: ".aletha/ratchet/ruff.toml",
  text: [
    "# Written by aletha init: the ratchet's thresholds for ruff. max-statements stands for 60 lines",
    "# per function (ruff counts statements); ruff has no rule for the 400 lines per file.",
    "respect-gitignore = false",
    `extend-exclude = [${RUFF_EXCLUDED}]`,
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

export const LINT_PRESET_ROWS: Readonly<Partial<Record<BuildToolName, LintPreset>>> = {
  uv: ruff("uv run --no-sync ruff", "uv.lock", "`uv add --dev ruff`"),
  poetry: ruff("poetry run ruff", "poetry.lock", "`poetry add --group dev ruff`"),
  pip: ruff(
    "python -I -m ruff",
    "requirements.txt",
    "a pinned line `ruff==<version>` in requirements.txt, then `python -I -m pip install -r requirements.txt`",
  ),
};

/** The config path of every preset, each once: the files `init` records as rendered. */
export const LINT_CONFIG_PATHS: readonly string[] = [
  ...new Set(Object.values(LINT_PRESET_ROWS).map(({ config }) => config.path)),
];
