import { Command, Option } from "commander";
import { CHANGES_FORMATS, runChanges } from "./changes.ts";
import type { ChangesOptions } from "./changes.ts";
import { SUMMARY_FORMATS, runSummary } from "./summary.ts";
import type { SummaryOptions } from "./summary.ts";

export { MetricsFailure } from "./git.ts";
export { readSummary } from "./summary.ts";
export type { Summary } from "./summary.ts";

/**
 * `trellis metrics changes [--ref <ref>] [--format text|csv]` and `trellis metrics summary [--ref
 * <ref>] [--until <date>] [--window <days>] [--days <n>] [--min-sample <n>] [--format …]`.
 */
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
  metrics
    .command("summary")
    .description(
      "one row per UTC day: revert rate and evidence shares over a rolling window; offline, git only",
    )
    .option("--ref <ref>", "branch, tag or commit whose first-parent history to read", "main")
    .option("--until <YYYY-MM-DD>", "the last day, in UTC (default: today)")
    .option("--window <days>", "days per window, ending with each row's day (1-3660)", "30")
    .option("--days <n>", "rows, one per day ending with --until (1-3660)", "1")
    .option("--min-sample <n>", "fewest changes in a window that give a rate (≥ 1)", "1")
    .addOption(
      new Option("--format <format>", "output format").choices(SUMMARY_FORMATS).default("text"),
    )
    .action((options: SummaryOptions) => {
      process.exitCode = runSummary(options);
    });
  return metrics;
}
