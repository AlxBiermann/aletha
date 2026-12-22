import {
  DEFAULT_API_URL,
  GITHUB_SNAPSHOT_PATH,
  SUMMARY_SCHEMAS,
  SUMMARY_SCHEMA_LATEST,
} from "@aletha/core";
import { Command, Option } from "commander";
import { CHANGES_FORMATS, runChanges } from "./changes.ts";
import type { ChangesOptions } from "./changes.ts";
import { runFetch } from "./fetch.ts";
import type { FetchOptions } from "./fetch.ts";
import { HOTSPOTS_FORMATS, runHotspots } from "./hotspots.ts";
import type { HotspotsOptions } from "./hotspots.ts";
import { SUMMARY_FORMATS, runSummary } from "./summary.ts";
import type { SummaryOptions } from "./summary.ts";
import { workflowCommand } from "./workflow.ts";

// What `aletha level` and `aletha map stale` read: the reader of `metrics summary`, the refusal it
// throws, the readers of a commit's tree (its regular files, the text of some of them, their
// bounds), of its first-parent history and of many versions of a file.
export {
  MetricsFailure,
  TREE_TEXT_BOUNDS,
  readBlobs,
  readFirstParentLog,
  readTreeFiles,
  readTreeTexts,
  resolveRef,
} from "./git.ts";
export { readSummary } from "./summary.ts";
// What `aletha ratchet packets` ranks its packets by.
export { readHotspots } from "./hotspots.ts";
// What `aletha cockpit sample` reads: the merged changes, and who approved them.
export { readChanges } from "./changes.ts";
export { readSnapshot } from "./snapshot.ts";
// What `aletha cockpit serve` runs again when its reader presses the button.
export { runFetch } from "./fetch.ts";

/**
 * `aletha metrics summary [--ref <ref>] [--until <date>] [--window <days>] [--days <n>]
 * [--min-sample <n>] [--github <file>] [--format …] [--schema <n>]`.
 */
function summaryCommand(): Command {
  return new Command("summary")
    .description(
      "one row per UTC day over a rolling window: revert rate, evidence shares, days from a repeated correction to its check and, with --github, flake rate, lead time and trust quota; offline",
    )
    .option("--ref <ref>", "branch, tag or commit whose first-parent history to read", "main")
    .option("--until <YYYY-MM-DD>", "the last day, in UTC (default: today)")
    .option("--window <days>", "days per window, ending with each row's day (1-3660)", "30")
    .option("--days <n>", "rows, one per day ending with --until (1-3660)", "1")
    .option(
      "--min-sample <n>",
      "fewest changes (CI attempts for the flake rate) in a window that give a rate (≥ 1)",
      "1",
    )
    .option(
      "--github <file>",
      `snapshot of \`metrics fetch\` (e.g. ${GITHUB_SNAPSHOT_PATH}): fills the flake rate, lead time, CI minutes and trust quota`,
    )
    .addOption(
      new Option("--format <format>", "output format").choices(SUMMARY_FORMATS).default("text"),
    )
    .option(
      "--schema <n>",
      `JSON schema to write, ${SUMMARY_SCHEMAS.map(({ schema }) => String(schema)).join(" or ")} (default: the latest, ${String(SUMMARY_SCHEMA_LATEST)}); --format json only`,
    )
    .action((options: SummaryOptions) => {
      process.exitCode = runSummary(options);
    });
}

/** `aletha metrics hotspots [--ref <ref>] [--until <date>] [--window <days>] [--format …]`. */
function hotspotsCommand(): Command {
  return new Command("hotspots")
    .description(
      "one row per file the merged changes of a window added or modified: changes, bytes and baseline violations at the ref; offline",
    )
    .option(
      "--ref <ref>",
      "branch, tag or commit whose first-parent history and tree to read",
      "main",
    )
    .option("--until <YYYY-MM-DD>", "the last day of the window, in UTC (default: today)")
    .option("--window <days>", "days in the window, ending with --until (1-3660)", "30")
    .addOption(
      new Option("--format <format>", "output format").choices(HOTSPOTS_FORMATS).default("text"),
    )
    .action((options: HotspotsOptions) => {
      process.exitCode = runHotspots(options);
    });
}

/**
 * `aletha metrics fetch [--repo <owner/name>] --since <date> [--out <file>] [--api-url <url>]
 * [--max-calls <n>] [--allow-rate-limit]`.
 */
function fetchCommand(): Command {
  return new Command("fetch")
    .description(
      "write a snapshot of merged PRs and Actions runs from the GitHub API (token: GITHUB_TOKEN or GH_TOKEN); the only metrics command that goes online",
    )
    .option("--repo <owner/name>", "GitHub repository (default: the origin remote's)")
    .requiredOption(
      "--since <YYYY-MM-DD>",
      "first UTC day: PRs merged and runs created from then on",
    )
    .option(
      "--out <file>",
      `snapshot file (default: ${GITHUB_SNAPSHOT_PATH} at the repository root)`,
    )
    .option(
      "--api-url <url>",
      "REST API base URL (GitHub Enterprise Server: https://<host>/api/v3)",
      DEFAULT_API_URL,
    )
    .option(
      "--max-calls <n>",
      "send at most n API requests (≥ 1); the next one stops the fetch as GitHub's rate limit would, keeping what it got",
    )
    .option(
      "--allow-rate-limit",
      "when GitHub's rate limit stops the fetch, print a GitHub Actions warning and exit 0; anything else still fails",
    )
    .action(async (options: FetchOptions) => {
      process.exitCode = await runFetch(options);
    });
}

/**
 * `aletha metrics changes [--ref <ref>] [--github <file>] [--format text|csv]`, `aletha metrics
 * summary …` (`summaryCommand`), `aletha metrics hotspots …` (`hotspotsCommand`), `aletha metrics
 * fetch …` (`fetchCommand`) and `aletha metrics workflow …` (`workflowCommand`).
 */
export function metricsCommand(): Command {
  const metrics = new Command("metrics").description(
    "K-2 metrics from git and a GitHub snapshot: merged changes, reverts, evidence (definitions: docs/architecture/metrics.md)",
  );
  metrics
    .command("changes")
    .description(
      "one row per first-parent commit of a branch: PR, revert, evidence status, with --github its CI attempts; offline",
    )
    .option("--ref <ref>", "branch, tag or commit whose first-parent history to read", "main")
    .option(
      "--github <file>",
      `snapshot of \`metrics fetch\` (e.g. ${GITHUB_SNAPSHOT_PATH}): fills ci_runs and ci_flaky_runs`,
    )
    .addOption(
      new Option("--format <format>", "output format").choices(CHANGES_FORMATS).default("text"),
    )
    .action((options: ChangesOptions) => {
      process.exitCode = runChanges(options);
    });
  metrics.addCommand(summaryCommand());
  metrics.addCommand(hotspotsCommand());
  metrics.addCommand(fetchCommand());
  metrics.addCommand(workflowCommand());
  return metrics;
}
