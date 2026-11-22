import { Command } from "commander";
import { runRatchet } from "./ratchet.ts";

const DEFAULT_BASELINE_PATH = ".trellis/baseline.json";

interface RatchetOptions {
  eslintJson: string;
  baseline: string;
  init?: true | undefined;
  base?: string | undefined;
  admitNewRules?: true | undefined;
}

/**
 * `trellis ratchet check|update --eslint-json <file> [--baseline <file>] [--base <ref>]
 * [--admit-new-rules]`.
 */
export function ratchetCommand(): Command {
  const ratchet = new Command("ratchet").description(
    "existing lint violations stay allowed but may only shrink (.trellis/baseline.json)",
  );
  const withOptions = (command: Command) =>
    command
      .requiredOption(
        "--eslint-json <file>",
        "output of `eslint -f json`, run from the working directory (the repo root)",
      )
      .option("--baseline <file>", "baseline file", DEFAULT_BASELINE_PATH);
  withOptions(
    ratchet
      .command("check")
      .description("fail when a rule/file count exceeds the baseline or ESLint could not parse")
      .option(
        "--base <ref>",
        "also fail when the baseline holds a count above the same file at <ref> (spell a branch as a full ref, e.g. refs/remotes/origin/main, so no tag shadows it)",
      )
      .option(
        "--admit-new-rules",
        "with --base: accept counts above <ref>'s baseline for rules it does not know at all, naming each",
      ),
  ).action(({ eslintJson, baseline, base, admitNewRules }: RatchetOptions) => {
    const admit = admitNewRules === true;
    process.exitCode = runRatchet("check", { eslintJson, baseline, base, admit });
  });
  withOptions(
    ratchet
      .command("update")
      .description("lower the baseline to the current counts; refuse if any count grew")
      .option("--init", "create the baseline from the current counts; refuse if it exists")
      .option(
        "--admit-new-rules",
        "also write the counts of rules the baseline does not know at all, naming each; refuse if there is none",
      ),
  ).action(({ eslintJson, baseline, init, admitNewRules }: RatchetOptions) => {
    const action = init === true ? "init" : "update";
    process.exitCode = runRatchet(action, { eslintJson, baseline, admit: admitNewRules === true });
  });
  return ratchet;
}
