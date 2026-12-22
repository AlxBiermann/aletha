import { DEFAULT_BASE } from "@aletha/core";
import { Command, InvalidArgumentError, Option } from "commander";
import { DEFAULT_BASELINE_PATH } from "./base.ts";
import { packetsCommand } from "./packets.ts";
import { planUpgradeCommand } from "./plan-upgrade.ts";
import { runRatchet } from "./ratchet.ts";

function reviewedMode(value: string, previous: string | undefined): string {
  if (previous !== undefined) throw new InvalidArgumentError("give --reviewed-upgrade only once");
  if (!["static", "exec", "static+exec", "exec+static"].includes(value)) {
    throw new InvalidArgumentError("expected static, exec, static+exec or exec+static");
  }
  return value;
}

function approvalRef(value: string, previous: string | undefined): string {
  if (previous !== undefined) throw new InvalidArgumentError("give --apply-upgrade only once");
  if (value !== DEFAULT_BASE) throw new InvalidArgumentError(`expected ${DEFAULT_BASE}`);
  return value;
}

interface RatchetOptions {
  eslintJson?: string | undefined;
  sarif?: string[] | undefined;
  baseline: string;
  init?: true | undefined;
  base?: string | undefined;
  admitNewRules?: true | undefined;
  admitNewRulesIfChanged?: string[] | undefined;
  reviewedUpgrade?: string | undefined;
  applyUpgrade?: string | undefined;
  admitFrom?: string | undefined;
  measure?: true | undefined;
  files?: string[] | undefined;
}

/**
 * The options both actions take: the inputs, at least one of them, the baseline file, and the
 * previous config's ESLint report.
 */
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
    .option("--baseline <file>", "baseline file", DEFAULT_BASELINE_PATH)
    .option(
      "--admit-from <file>",
      "output of `eslint -f json` for the same tree with the previous config: admit per file and rule only the counts and measured values the config change adds (check: with --base; not with --sarif)",
    );
}

function registerCheck(ratchet: Command): void {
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
        "--admit-new-rules-if-changed <paths...>",
        "with --base: act as --admit-new-rules when one of these paths (from the working directory; :(glob)<pattern>, quoted, for every file git matches) differs from the merge base of HEAD and <ref>, working tree included; otherwise admit nothing",
      )
      .option(
        "--reviewed-upgrade <mode>",
        "with --base and --admit-new-rules-if-changed: check a protected config-only upgrade (static, exec, static+exec or exec+static; current row first)",
        reviewedMode,
      )
      .option(
        "--files <paths...>",
        "judge only these files, each against its own baseline entries; only what is above it, no --base, no --sarif",
      ),
  ).action((options: RatchetOptions) => {
    const { eslintJson, sarif = [], baseline, base, admitNewRules, admitFrom, files } = options;
    const admit = admitNewRules === true;
    const admitIfChanged = options.admitNewRulesIfChanged;
    const run = { eslintJson, sarif, baseline, base, admit, admitFrom, admitIfChanged, files };
    process.exitCode = runRatchet("check", {
      ...run,
      reviewedUpgrade: options.reviewedUpgrade,
      measure: false,
    });
  });
}

/** At least one of `--eslint-json` and `--sarif` is required on both check and update. */
export function ratchetCommand(): Command {
  const ratchet = new Command("ratchet").description(
    "existing lint violations stay allowed but may only shrink (.aletha/baseline.json)",
  );
  registerCheck(ratchet);
  const update = withOptions(
    ratchet
      .command("update")
      .description(
        "lower the baseline to the current counts and measured values; refuse if any grew",
      )
      .option("--init", "create the baseline from the current counts; refuse if it exists")
      .addOption(
        new Option(
          "--apply-upgrade <ref>",
          `write the approved target from ${DEFAULT_BASE} with fresh reports from all phases`,
        )
          .argParser(approvalRef)
          .conflicts(["init", "measure", "admitNewRules", "admitFrom"]),
      )
      .option(
        "--admit-new-rules",
        "also write the counts of rules the baseline does not know at all, naming each; refuse if there is none",
      )
      .option(
        "--measure",
        "turn a counts-only (schema 1) baseline into schema 2: also record the measured value of every complexity, max-depth, max-params, max-lines-per-function and max-lines violation (--init always records them)",
      ),
  );
  // Commander normally takes the last file. Never silently discard an input or override here.
  const seen = new Set<string>();
  let duplicate: string | undefined;
  for (const name of ["eslint-json", "baseline"]) {
    update.on(`option:${name}`, () => {
      if (seen.has(name)) duplicate = name;
      seen.add(name);
    });
  }
  update.action((options: RatchetOptions) => {
    const apply = options.applyUpgrade !== undefined;
    if (apply && duplicate !== undefined)
      update.error(`give --${duplicate} only once with --apply-upgrade`);
    const { eslintJson, sarif = [], baseline, init, admitNewRules, admitFrom, measure } = options;
    const action = init === true ? "init" : "update";
    const admit = admitNewRules === true;
    const run = { eslintJson, sarif, baseline, admit, admitFrom, measure: measure === true, apply };
    process.exitCode = runRatchet(action, run);
  });
  ratchet.addCommand(planUpgradeCommand(DEFAULT_BASELINE_PATH));
  ratchet.addCommand(packetsCommand());
  return ratchet;
}
