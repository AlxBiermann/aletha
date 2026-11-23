import {
  MetricsError,
  changeRows,
  summaryCsv,
  summaryJson,
  summaryRows,
  summarySpec,
  summaryText,
} from "@trellis/core";
import type { SummaryInput, SummaryRow, SummarySpec } from "@trellis/core";
import { MetricsFailure, readBundleAt, readFirstParentLog, resolveRef } from "./git.ts";
import { readSnapshot } from "./snapshot.ts";
import type { LoadedSnapshot } from "./snapshot.ts";

const COMMAND = "metrics summary";

/** The output formats of `metrics summary`. */
export const SUMMARY_FORMATS = ["text", "csv", "json"] as const;

export interface SummaryOptions {
  readonly ref: string;
  readonly until?: string;
  readonly window: string;
  readonly days: string;
  readonly minSample: string;
  readonly github?: string;
  readonly format: (typeof SUMMARY_FORMATS)[number];
}

/**
 * What `readSummary` returns: the full SHA of the ref, the checked spec, the daily rows, and the
 * `--github` snapshot they were computed with (null without one).
 */
export interface Summary {
  readonly sha: string;
  readonly spec: SummarySpec;
  readonly rows: SummaryRow[];
  readonly snapshot: LoadedSnapshot | null;
}

/**
 * The daily summary of the first-parent history of `ref` in the repository at `cwd`: the reader
 * `trellis metrics summary` prints and `trellis level` reads. Checks `input`, then the GitHub
 * snapshot `github` (a path from `cwd`; it fills the flake-rate and lead-time columns), before
 * reading git, then refuses like `metrics changes` (outside a repository, shallow or partial clone,
 * unknown ref); every refusal is a `MetricsFailure` whose lines name the option or the fix.
 * Offline; runs nothing from the repository.
 */
export function readSummary(
  ref: string,
  input: SummaryInput,
  cwd: string,
  github: string | null = null,
): Summary {
  let spec: SummarySpec;
  try {
    spec = summarySpec(input);
  } catch (error) {
    if (!(error instanceof MetricsError)) throw error;
    throw new MetricsFailure([`${COMMAND}: ${error.message}`]);
  }
  const snapshot = github === null ? null : readSnapshot(COMMAND, github, cwd);
  const sha = resolveRef(COMMAND, ref, cwd);
  const commits = readFirstParentLog(sha, cwd);
  const changes = changeRows(commits, (commit, issue) => readBundleAt(commit, issue, cwd));
  return { sha, spec, rows: summaryRows(changes, spec, snapshot?.ci ?? null), snapshot };
}

/** The output of `summary` in `format`; text starts with the snapshot's line. */
function render({ sha, spec, rows, snapshot }: Summary, format: SummaryOptions["format"]): string {
  if (format === "csv") return summaryCsv(rows);
  if (format === "json") return summaryJson(sha, spec, rows);
  const text = summaryText(rows, spec, snapshot?.ci ?? null);
  return snapshot === null ? text : `${snapshot.line}\n\n${text}`;
}

/** `trellis metrics summary`: prints the rows; a refusal goes to stderr. Returns the exit code. */
export function runSummary(options: SummaryOptions, cwd = process.cwd()): number {
  const input = {
    // The default `--until`: today in UTC.
    until: options.until ?? new Date().toISOString().slice(0, 10),
    window: options.window,
    days: options.days,
    minSample: options.minSample,
  };
  try {
    const summary = readSummary(options.ref, input, cwd, options.github ?? null);
    process.stdout.write(render(summary, options.format));
    return 0;
  } catch (error) {
    if (!(error instanceof MetricsFailure)) throw error;
    for (const line of error.lines) console.error(line);
    return 1;
  }
}
