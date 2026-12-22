/** The shape of a build tool's lint preset, a row of `LINT_PRESET_ROWS` (`lint-preset-rows.ts`). */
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
  readonly configs: readonly LintConfigFile[];
}

/**
 * A preset, with `instead` the steps in place of `steps` when the root has `entry`, as
 * `BUILD_TOOL_ROWS` chooses a build tool's row (`Cargo.lock`: `--locked`); and `also`, a further
 * step the root gets when it has one of `entries`: the config of a linter the repository
 * configures itself, which `init` cannot write.
 */
export interface LintPresetRow extends LintPreset {
  readonly instead?: readonly [entry: string, steps: readonly SarifStep[]];
  readonly also?: { readonly entries: readonly string[]; readonly step: SarifStep };
}
