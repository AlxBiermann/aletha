import { Command } from "commander";
import { runRatchet } from "./ratchet.ts";

const DEFAULT_BASELINE_PATH = ".aletha/baseline.json";

interface RatchetOptions {
  eslintJson?: string | undefined;
  sarif?: string[] | undefined;
  baseline: string;
  init?: true | undefined;
  base?: string | undefined;
  admitNewRules?: true | undefined;
  measure?: true | undefined;
  files?: string[] | undefined;
}

/** The options both actions take: the inputs, at least one of them, and the baseline file. */
function withOptions(command: Command): Command {
  return command
    .option(
      "--eslint-json <file>",
      "output of `eslint -f json`, run from the working directory (the repo root)",
    )
    .option(
      "--sarif <files...>",
      "SARIF 2.1.0 logs of other linters, run from the working directory; rule ids become <tool>/<rule>",
    )
    .option("--baseline <file>", "baseline file", DEFAULT_BASELINE_PATH);
}

/**
 * `aletha ratchet check|update [--eslint-json <file>] [--sarif <file…>] [--baseline <file>]
 * [--base <ref>] [--admit-new-rules] [--measure]`; `check` also takes `--files <path…>`. At least
 * one of `--eslint-json` and `--sarif` is given.
 */
export function ratchetCommand(): Command {
  const ratchet = new Command("ratchet").description(
    "existing lint violations stay allowed but may only shrink (.aletha/baseline.json)",
  );
  withOptions(
    ratchet
      .command("check")
      .description(
        "fail when a rule/file count or a measured value exceeds the baseline or an input holds a message without a rule id",
      )
      .option(
        "--base <ref>",
        "also fail when the baseline holds a count above the same file at <ref> (spell a branch as a full ref, e.g. refs/remotes/origin/main, so no tag shadows it)",
      )
      .option(
        "--admit-new-rules",
        "with --base: accept counts above <ref>'s baseline for rules it does not know at all, naming each",
      )
      .option(
        "--files <paths...>",
        "judge only these files, each against its own baseline entries; only what is above it, no --base, no --sarif",
      ),
  ).action(({ eslintJson, sarif = [], baseline, base, admitNewRules, files }: RatchetOptions) => {
    const admit = admitNewRules === true;
    const run = { eslintJson, sarif, baseline, base, admit, measure: false, files };
    process.exitCode = runRatchet("check", run);
  });
  withOptions(
    ratchet
      .command("update")
      .description(
        "lower the baseline to the current counts and measured values; refuse if any grew",
      )
      .option("--init", "create the baseline from the current counts; refuse if it exists")
      .option(
        "--admit-new-rules",
        "also write the counts of rules the baseline does not know at all, naming each; refuse if there is none",
      )
      .option(
        "--measure",
        "turn a counts-only (schema 1) baseline into schema 2: also record the measured value of every complexity, max-depth, max-params, max-lines-per-function and max-lines violation (--init always records them)",
      ),
  ).action(({ eslintJson, sarif = [], baseline, init, admitNewRules, measure }: RatchetOptions) => {
    const action = init === true ? "init" : "update";
    const admit = admitNewRules === true;
    const run = { eslintJson, sarif, baseline, admit, measure: measure === true };
    process.exitCode = runRatchet(action, run);
  });
  return ratchet;
}
