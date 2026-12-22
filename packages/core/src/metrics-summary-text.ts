import { baselineLine } from "./metrics-baseline.ts";
import { ciGap, ciMinutesGap } from "./metrics-ci.ts";
import type { CiData } from "./metrics-ci.ts";
import { windowCorrectionsLine } from "./metrics-corrections.ts";
import { windowRoundsLine } from "./metrics-rounds.ts";
import { UNMEASURED, addDays, cell } from "./metrics-summary.ts";
import type { SummaryRow, SummarySpec } from "./metrics-summary.ts";
import { windowTokensLine } from "./metrics-tokens.ts";
import { windowTrustLine } from "./metrics-trust.ts";

// K-2 metrics, the daily summary as text: one block per row of `metrics-summary.ts`, one line per
// measure with its fraction, or why it is empty. Pure.

/** The columns git cannot fill. */
type GroupColumn = keyof typeof UNMEASURED;

/** The groups of columns git cannot fill, with why; one `not measured:` line each while empty. */
const SUMMARY_UNMEASURED_GROUPS: readonly {
  readonly name: string;
  readonly columns: readonly GroupColumn[];
  readonly why: string;
}[] = [
  {
    name: "flake rate",
    columns: ["ci_runs", "ci_flaky_runs", "flake_rate"],
    why: "needs a GitHub snapshot",
  },
  {
    name: "lead time",
    columns: ["lead_time_n", "lead_time_p50_hours", "lead_time_p90_hours"],
    why: "needs a GitHub snapshot",
  },
  {
    name: "CI minutes",
    columns: ["ci_minutes", "ci_minutes_per_change"],
    why: "needs a GitHub snapshot",
  },
];

/** What a snapshot covers (its first and last UTC day), its pull requests and its runs. */
type Coverage = Pick<CiData, "since" | "until" | "pulls" | "runs" | "jobData">;

/** The first day of `row`'s window. */
const windowFirst = (row: SummaryRow, spec: SummarySpec) =>
  addDays(row.date, 1 - (row.window_days ?? spec.window));

/**
 * The flake-rate line of `row` computed with a snapshot covering `ci`: the rate with its fraction
 * of CI attempts, `-` and why, or why the snapshot cannot measure the window.
 */
function flakeLine(row: SummaryRow, spec: SummarySpec, ci: Coverage): string {
  if (row.ci_runs === null || row.ci_flaky_runs === null) {
    const why = ciGap(ci, windowFirst(row, spec), row.date) ?? "needs a GitHub snapshot";
    return `  not measured: flake rate (${why})`;
  }
  const fraction = `${String(row.ci_flaky_runs)} of ${String(row.ci_runs)} CI attempts`;
  if (row.flake_rate !== null) return `  flake rate ${row.flake_rate.toFixed(4)} (${fraction})`;
  const why =
    row.ci_runs === 0
      ? "no CI attempts in the window"
      : `below the minimum sample of ${String(spec.minSample)} CI attempts`;
  return `  flake rate - (${fraction}: ${why})`;
}

/**
 * The lead-time line of `row` computed with a snapshot covering `ci`: p50 and p90 with the changes
 * that have a lead time out of all changes, `-` and why, or why the snapshot cannot measure the
 * window.
 */
function leadTimeLine(row: SummaryRow, spec: SummarySpec, ci: Coverage): string {
  if (row.lead_time_n === null) {
    const why = ciGap(ci, windowFirst(row, spec), row.date) ?? "needs a GitHub snapshot";
    return `  not measured: lead time (${why})`;
  }
  const fraction = `${String(row.lead_time_n)} of ${String(row.changes)} changes`;
  if (row.lead_time_p50_hours !== null && row.lead_time_p90_hours !== null) {
    const p50 = cell(row, "lead_time_p50_hours");
    return `  lead time p50 ${p50} h, p90 ${cell(row, "lead_time_p90_hours")} h (${fraction})`;
  }
  const why =
    row.lead_time_n > 0
      ? `below the minimum sample of ${String(spec.minSample)} changes`
      : row.changes === 0
        ? "no changes in the window"
        : "no change in the window has a lead time";
  return `  lead time - (${fraction}: ${why})`;
}

/**
 * The CI-minutes line of `row` computed with a snapshot covering `ci`: the window's runner minutes
 * and those per change with the change count, `-` and why, or why they are not measured.
 */
function minutesLine(row: SummaryRow, spec: SummarySpec, ci: Coverage): string {
  if (row.ci_minutes === null) {
    const why = ciMinutesGap(ci, windowFirst(row, spec), row.date) ?? "needs a GitHub snapshot";
    return `  not measured: CI minutes (${why})`;
  }
  const total = `  CI minutes ${cell(row, "ci_minutes")}`;
  const changes = `${String(row.changes)} changes`;
  if (row.ci_minutes_per_change !== null) {
    return `${total}, per change ${cell(row, "ci_minutes_per_change")} (${changes})`;
  }
  const why =
    row.changes === 0
      ? "no changes in the window"
      : `below the minimum sample of ${String(spec.minSample)} changes`;
  return `${total}, per change - (${changes}: ${why})`;
}

/** The text line of each group a GitHub snapshot fills, by group name. */
const SNAPSHOT_LINES: Readonly<
  Record<string, (row: SummaryRow, spec: SummarySpec, ci: Coverage) => string>
> = { "flake rate": flakeLine, "lead time": leadTimeLine, "CI minutes": minutesLine };

/** The lines of each column group git cannot fill: `not measured:` and why, or their values. */
function groupLines(row: SummaryRow, spec: SummarySpec, ci: Coverage | null): string[][] {
  return SUMMARY_UNMEASURED_GROUPS.map((group) => {
    const line = ci === null ? undefined : SNAPSHOT_LINES[group.name];
    if (ci !== null && line !== undefined) return [line(row, spec, ci)];
    if (group.columns.every((column) => row[column] === null)) {
      return [`  not measured: ${group.name} (${group.why})`];
    }
    return group.columns.map((column) => `  ${column} ${cell(row, column) || "-"}`);
  });
}

/** The lines of one row; a rate reads `<label> 0.9859 (70 of 71)`, an empty one `-` and why. */
function rowLines(row: SummaryRow, spec: SummarySpec, ci: Coverage | null): string[] {
  const days = row.window_days ?? spec.window;
  const why =
    row.changes === 0
      ? "no changes in the window"
      : `below the minimum sample of ${String(spec.minSample)} changes`;
  const rateLine = (label: string, rate: number | null, numerator: number | null) => {
    const fraction = `${String(numerator)} of ${String(row.changes)}`;
    return rate === null
      ? `  ${label} - (${fraction}: ${why})`
      : `  ${label} ${rate.toFixed(4)} (${fraction})`;
  };
  const [flake = [], ...others] = groupLines(row, spec, ci);
  return [
    `${row.date}: ${String(days)} ${days === 1 ? "day" : "days"}, ${addDays(row.date, 1 - days)} to ${row.date}`,
    `  changes ${String(row.changes)}`,
    rateLine("revert rate", row.revert_rate, row.reverted),
    `  unresolved reverts ${String(row.reverts_unresolved)}`,
    rateLine("evidence share", row.evidence_share, row.evidence_changes),
    rateLine("media evidence share", row.media_evidence_share, row.media_evidence_changes),
    ...flake,
    windowRoundsLine(row, row.changes ?? 0, spec.minSample),
    ...others.flat(),
    windowTokensLine(row, row.changes ?? 0, spec.minSample),
    baselineLine(row.date, row.baseline_violations),
    windowTrustLine(row, ci, { first: windowFirst(row, spec), day: row.date }, spec.minSample),
    windowCorrectionsLine(row, row.date),
  ];
}

/**
 * `aletha metrics summary --format text`: a block per row, oldest first, blank-line separated.
 * `ci`, the coverage of the GitHub snapshot the rows were computed with, words the flake rate.
 */
export function summaryText(
  rows: readonly SummaryRow[],
  spec: SummarySpec,
  ci: Coverage | null = null,
): string {
  return `${rows.map((row) => rowLines(row, spec, ci).join("\n")).join("\n\n")}\n`;
}
