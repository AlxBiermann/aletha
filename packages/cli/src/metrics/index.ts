import { Command, Option } from "commander";
import { CHANGES_FORMATS, runChanges } from "./changes.ts";
import type { ChangesOptions } from "./changes.ts";

/** `trellis metrics changes [--ref <ref>] [--format text|csv]`. */
export function metricsCommand(): Command {
  const metrics = new Command("metrics").description(
    "K-2 metrics from git: merged changes, reverts, evidence (definitions: docs/architecture.md, Metrics)",
  );
  metrics
    .command("changes")
    .description(
      "one row per first-parent commit of a branch: PR, revert, evidence status; offline, git only",
    )
    .option("--ref <ref>", "branch, tag or commit whose first-parent history to read", "main")
    .addOption(
      new Option("--format <format>", "output format").choices(CHANGES_FORMATS).default("text"),
    )
    .action((options: ChangesOptions) => {
      process.exitCode = runChanges(options);
    });
  return metrics;
}
