import { ciCounts, ciGap, ciMinutes, ciMinutesGap, windowSeconds } from "./metrics-ci.ts";
import type { CiData } from "./metrics-ci.ts";
import { changesLeadTime, nearestRank } from "./metrics-lead-time.ts";
import { COST_DECIMALS, windowTokens } from "./metrics-tokens.ts";
import { MetricsError, formatCsv } from "./metrics.ts";
import type { ChangeLeadTime, ChangeRow, ChangesLeadTime } from "./metrics.ts";

// K-2 metrics, the daily summary: one row per UTC day over a rolling window of the per-change
// rows of `metrics.ts`. Pure; the definitions are in `docs/architecture/metrics.md`, "Daily
// summary". Text, CSV and JSON are all rendered from the rows `summaryRows` returns, so they
// cannot disagree.

/**
 * The CSV header of `aletha metrics summary`, a contract: columns are never renamed, reordered
 * or removed, only appended. An empty cell (JSON `null`) means "not measured", never zero.
 */
export const SUMMARY_COLUMNS = [
  "date",
  "window_days",
  "changes",
  "reverted",
  "reverts_unresolved",
  "revert_rate",
  "evidence_changes",
  "evidence_share",
  "media_evidence_changes",
  "media_evidence_share",
  "ci_runs",
  "ci_flaky_runs",
  "flake_rate",
  "lead_time_n",
  "lead_time_p50_hours",
  "lead_time_p90_hours",
  "ci_minutes",
  "ci_minutes_per_change",
  "tokens_per_change",
  "token_changes",
  "cost_per_change_usd",
] as const;

export type SummaryColumn = (typeof SUMMARY_COLUMNS)[number];

/** One day of the summary: `date` (`YYYY-MM-DD`), every other column a number or null. */
export type SummaryRow = { readonly date: string } & Readonly<
  Record<Exclude<SummaryColumn, "date">, number | null>
>;

/**
 * The JSON schemas of `aletha metrics summary --format json`: each schema number with the number
 * of leading `SUMMARY_COLUMNS` its rows hold, oldest first. Each appended column gets a new schema
 * number, so a strict reader that pins one (`--schema <n>`) keeps the shape it knows.
 */
export const SUMMARY_SCHEMAS: readonly { readonly schema: number; readonly columns: number }[] = [
  { schema: 1, columns: 19 },
  { schema: 2, columns: 21 },
];

/** The latest JSON schema: what `summaryJson` writes without `--schema`. */
export const SUMMARY_SCHEMA_LATEST = SUMMARY_SCHEMAS.at(-1)?.schema ?? 1;

/** Option text of a whole number; `NO_LEADING_ZERO` also refuses `01`. */
const DIGITS = /^\d+$/;
const NO_LEADING_ZERO = /^[1-9]\d*$/;

/** `value` as a number: itself, or its text when it matches `digits`; else NaN. */
function optionNumber(value: number | string, digits: RegExp = DIGITS): number {
  return typeof value === "number" ? value : digits.test(value) ? Number(value) : NaN;
}

/** The entry of `SUMMARY_SCHEMAS` that `--schema <value>` names (no leading zero), if any. */
function schemaEntry(value: number | string) {
  const number = optionNumber(value, NO_LEADING_ZERO);
  return SUMMARY_SCHEMAS.find(({ schema }) => schema === number);
}

/**
 * The schema `--schema <value>` names; a `MetricsError` naming the supported ones for a value that
 * is no whole number or no schema of `SUMMARY_SCHEMAS`.
 */
export function summarySchema(value: number | string): number {
  const entry = schemaEntry(value);
  if (entry !== undefined) return entry.schema;
  const supported = SUMMARY_SCHEMAS.map(({ schema }) => String(schema)).join(", ");
  throw new MetricsError(
    `--schema ${String(value)}: supported ${supported}; omit --schema for the latest (${String(SUMMARY_SCHEMA_LATEST)})`,
  );
}

/** Decimals of the columns printed with a fixed number of them; the others are whole numbers. */
export const SUMMARY_DECIMALS: Partial<Record<SummaryColumn, number>> = {
  revert_rate: 4,
  evidence_share: 4,
  media_evidence_share: 4,
  flake_rate: 4,
  lead_time_p50_hours: 1,
  lead_time_p90_hours: 1,
  ci_minutes: 1,
  ci_minutes_per_change: 1,
  cost_per_change_usd: COST_DECIMALS,
};

/** The largest `--window` and `--days`: ten years of days. */
const SUMMARY_MAX_DAYS = 3660;

/** What the summary covers: validated by `summarySpec`. */
export interface SummarySpec {
  /** The last day, `YYYY-MM-DD` (UTC), from 1970-01-01 on. */
  readonly until: string;
  /** Days per window, 1 to `SUMMARY_MAX_DAYS`. */
  readonly window: number;
  /** Rows, one per day ending with `until`, 1 to `SUMMARY_MAX_DAYS`. */
  readonly days: number;
  /** The smallest denominator a rate is computed from; below it the rate is empty. At least 1. */
  readonly minSample: number;
}

/** `summarySpec`'s input: numbers, or the option text as typed. */
export interface SummaryInput {
  readonly until: string;
  readonly window: number | string;
  readonly days: number | string;
  readonly minSample: number | string;
}

const DAY_MS = 86_400_000;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** `date` (`YYYY-MM-DD`) moved by `days` whole days: the day arithmetic of every metrics window. */
export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Whether `text` is a real calendar date `YYYY-MM-DD` from 1970-01-01 on. */
function isSummaryDate(text: string): boolean {
  const match = DATE.exec(text);
  if (match === null) return false;
  const [, year, month, day] = match.map(Number);
  const time = Date.UTC(year ?? 0, (month ?? 0) - 1, day ?? 0);
  return year !== undefined && year >= 1970 && new Date(time).toISOString().startsWith(text);
}

/** A whole number from 1 to `max` from `value`, else a `MetricsError` naming `option`. */
function wholeNumber(option: string, value: number | string, max: number): number {
  const number = optionNumber(value);
  if (Number.isSafeInteger(number) && number >= 1 && number <= max) return number;
  throw new MetricsError(
    `${option} must be a whole number from 1 to ${String(max)}, got ${JSON.stringify(value)}`,
  );
}

/** The checked spec of `input`; a `MetricsError` naming the option of the first invalid value. */
export function summarySpec(input: SummaryInput): SummarySpec {
  if (!isSummaryDate(input.until)) {
    throw new MetricsError(
      `--until must be a real date YYYY-MM-DD from 1970-01-01 on, got ${JSON.stringify(input.until)}`,
    );
  }
  return {
    until: input.until,
    window: wholeNumber("--window", input.window, SUMMARY_MAX_DAYS),
    days: wholeNumber("--days", input.days, SUMMARY_MAX_DAYS),
    minSample: wholeNumber("--min-sample", input.minSample, Number.MAX_SAFE_INTEGER),
  };
}

/**
 * `numerator / denominator` rounded half up to four decimals, computed in whole numbers so no
 * binary fraction can tip it; null when `denominator` is below `minSample` (always for 0).
 */
export function summaryRate(numerator: number, denominator: number, minSample: number) {
  if (denominator < Math.max(1, minSample)) return null;
  return Math.floor((numerator * 20_000 + denominator) / (2 * denominator)) / 10_000;
}

/** The UTC day of a change row. */
const dayOf = (row: ChangeRow) => row.mergedAt.slice(0, 10);

/** Per commit SHA, the reverts that target it. */
function revertsByTarget(rows: readonly ChangeRow[]): Map<string, ChangeRow[]> {
  const byTarget = new Map<string, ChangeRow[]>();
  for (const row of rows) {
    if (row.kind === "revert" && row.reverts !== null) {
      byTarget.set(row.reverts, [...(byTarget.get(row.reverts) ?? []), row]);
    }
  }
  return byTarget;
}

/**
 * Whether `sha` stands reverted at the end of `day`: a revert of it merged on or before `day` that
 * is not itself reverted by then. A revert or re-land after `day` changes nothing for `day`.
 */
function revertedAsOf(sha: string, day: string, byTarget: Map<string, ChangeRow[]>): boolean {
  return (byTarget.get(sha) ?? []).some(
    (revert) => dayOf(revert) <= day && !revertedAsOf(revert.commit, day, byTarget),
  );
}

/** The per-change rows, per SHA the reverts that target it, and the lead times of the changes. */
interface History {
  readonly rows: readonly ChangeRow[];
  readonly byTarget: Map<string, ChangeRow[]>;
  readonly leadTimes: ChangesLeadTime;
}

/** The git-measured columns of the window `[first, day]`. */
function measuredRow(history: History, first: string, day: string, minSample: number) {
  const inWindow = history.rows.filter((row) => first <= dayOf(row) && dayOf(row) <= day);
  const changes = inWindow.filter(({ kind }) => kind === "change");
  const count = (keep: (row: ChangeRow) => boolean) => changes.filter(keep).length;
  const reverted = count(({ commit }) => revertedAsOf(commit, day, history.byTarget));
  const evidence = count(({ evidence: state }) => state === "yes");
  const media = count(({ mediaEvidence }) => mediaEvidence);
  const rate = (n: number) => summaryRate(n, changes.length, minSample);
  return {
    changes: changes.length,
    reverted,
    reverts_unresolved: inWindow.filter(
      ({ kind, reverts }) => kind === "revert" && reverts === null,
    ).length,
    revert_rate: rate(reverted),
    evidence_changes: evidence,
    evidence_share: rate(evidence),
    media_evidence_changes: media,
    media_evidence_share: rate(media),
  };
}

/** The columns git cannot fill: null until a GitHub snapshot fills them. */
const UNMEASURED = {
  ci_runs: null,
  ci_flaky_runs: null,
  flake_rate: null,
  lead_time_n: null,
  lead_time_p50_hours: null,
  lead_time_p90_hours: null,
  ci_minutes: null,
  ci_minutes_per_change: null,
} as const;

/** The token columns of the window `[first, day]` from its changes' usage files (#636). */
function tokenColumns(history: History, first: string, day: string, minSample: number) {
  const changes = history.rows.filter(
    (row) => row.kind === "change" && first <= dayOf(row) && dayOf(row) <= day,
  );
  return windowTokens(
    changes.map(({ tokens }) => tokens ?? null),
    minSample,
  );
}

/**
 * The flake-rate columns of the window `[first, day]` from `ci`; none (they stay null) when the
 * snapshot does not cover the whole window. `--min-sample` applies to `ci_runs`.
 */
function flakeColumns(ci: CiData | null, first: string, day: string, minSample: number) {
  if (ci === null || ciGap(ci, first, day) !== null) return {};
  const { runs, flaky } = ciCounts(ci.attempts, first, day);
  return { ci_runs: runs, ci_flaky_runs: flaky, flake_rate: summaryRate(flaky, runs, minSample) };
}

/**
 * The lead-time columns of the window `[first, day]` from `ci`; none (they stay null) when the
 * snapshot does not cover the whole window. `lead_time_n` counts the window's changes with a lead
 * time; the nearest-rank p50 and p90 are empty when it is below `--min-sample` (always for 0).
 */
function leadTimeColumns(
  history: History,
  ci: CiData | null,
  window: { readonly first: string; readonly day: string },
  minSample: number,
) {
  if (ci === null || ciGap(ci, window.first, window.day) !== null) return {};
  const hours = history.rows
    .filter((row) => window.first <= dayOf(row) && dayOf(row) <= window.day)
    .flatMap(({ commit }) => history.leadTimes.get(commit)?.hours ?? []);
  const enough = hours.length >= Math.max(1, minSample);
  return {
    lead_time_n: hours.length,
    lead_time_p50_hours: enough ? nearestRank(hours, 50) : null,
    lead_time_p90_hours: enough ? nearestRank(hours, 90) : null,
  };
}

/**
 * The CI-minutes columns of the window `[first, day]` from `ci`: the runner minutes of every job
 * that started in it, and those over its `changes`; none (they stay null) when `ciMinutesGap`
 * names a reason. `ci_minutes_per_change` is empty below `--min-sample` changes (always for 0).
 */
function minutesColumns(
  ci: CiData | null,
  window: { readonly first: string; readonly day: string },
  changes: number,
  minSample: number,
) {
  if (ci === null || ciMinutesGap(ci, window.first, window.day) !== null) return {};
  const seconds = windowSeconds(ci.runs, window.first, window.day);
  const enough = changes >= Math.max(1, minSample);
  return {
    ci_minutes: ciMinutes(seconds),
    ci_minutes_per_change: enough ? ciMinutes(seconds, changes) : null,
  };
}

/**
 * The summary of `rows` (the per-change rows of a first-parent history, any order): one row per
 * day from `until − days + 1` to `until`, oldest first, each over the `window` UTC days ending
 * with it. Changes merged after a day never count for it. `ci` (from a GitHub snapshot) fills the
 * flake-rate, lead-time and CI-minutes columns.
 */
export function summaryRows(
  rows: readonly ChangeRow[],
  spec: SummarySpec,
  ci: CiData | null = null,
): SummaryRow[] {
  const history: History = {
    rows,
    byTarget: revertsByTarget(rows),
    leadTimes: ci === null ? new Map<string, ChangeLeadTime>() : changesLeadTime(ci.pulls, rows),
  };
  return Array.from({ length: spec.days }, (_, i) => {
    const date = addDays(spec.until, i - spec.days + 1);
    const first = addDays(date, 1 - spec.window);
    const measured = measuredRow(history, first, date, spec.minSample);
    return {
      date,
      window_days: spec.window,
      ...measured,
      ...UNMEASURED,
      ...tokenColumns(history, first, date, spec.minSample),
      ...flakeColumns(ci, first, date, spec.minSample),
      ...leadTimeColumns(history, ci, { first, day: date }, spec.minSample),
      ...minutesColumns(ci, { first, day: date }, measured.changes, spec.minSample),
    };
  });
}

/** The CSV cell of `column` in `row`: empty for null, fixed decimals for rates. */
function cell(row: SummaryRow, column: SummaryColumn): string {
  const value = row[column];
  if (value === null) return "";
  if (typeof value === "string") return value;
  const decimals = SUMMARY_DECIMALS[column];
  return decimals === undefined ? String(value) : value.toFixed(decimals);
}

/** `aletha metrics summary --format csv`: the header, then one line per row. */
export function summaryCsv(rows: readonly SummaryRow[]): string {
  return formatCsv([
    SUMMARY_COLUMNS,
    ...rows.map((row) => SUMMARY_COLUMNS.map((column) => cell(row, column))),
  ]);
}

/**
 * `aletha metrics summary --format json`: `{schema, ref, min_sample, rows}`, two-space indent,
 * each row's keys the columns of `schema` (default the latest; checked by `summarySchema`) in CSV
 * column order.
 */
export function summaryJson(
  ref: string,
  spec: SummarySpec,
  rows: readonly SummaryRow[],
  schema: number = SUMMARY_SCHEMA_LATEST,
): string {
  const columns = SUMMARY_COLUMNS.slice(0, schemaEntry(summarySchema(schema))?.columns);
  const ordered = rows.map((row) =>
    Object.fromEntries(columns.map((column) => [column, row[column]])),
  );
  const document = { schema, ref, min_sample: spec.minSample, rows: ordered };
  return `${JSON.stringify(document, null, 2)}\n`;
}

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

/** Why a window has no token columns. */
const NO_TOKENS = "no change in the window has a valid usage file in a passing bundle";

/**
 * The tokens line of `row`: tokens and cost per change over the changes with tokens, `-` and why,
 * or that no change in the window has any.
 */
function tokensLine(row: SummaryRow, spec: SummarySpec): string {
  const n = row.token_changes ?? 0;
  if (n === 0) return `  not measured: tokens (${NO_TOKENS})`;
  const fraction = `${String(n)} of ${String(row.changes)} changes`;
  if (row.tokens_per_change === null) {
    return `  tokens per change - (${fraction}: below the minimum sample of ${String(spec.minSample)} changes)`;
  }
  const cost =
    row.cost_per_change_usd === null
      ? ", cost not measured (a change without one)"
      : `, cost per change ${cell(row, "cost_per_change_usd")} USD`;
  return `  tokens per change ${cell(row, "tokens_per_change")}${cost} (${fraction})`;
}

/** What a snapshot covers (its first and last UTC day) and its runs. */
type Coverage = Pick<CiData, "since" | "until" | "runs" | "jobData">;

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

/** The lines of the column groups git cannot fill: `not measured:` and why, or their values. */
function groupLines(row: SummaryRow, spec: SummarySpec, ci: Coverage | null): string[] {
  return SUMMARY_UNMEASURED_GROUPS.flatMap((group) => {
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
  return [
    `${row.date}: ${String(days)} ${days === 1 ? "day" : "days"}, ${addDays(row.date, 1 - days)} to ${row.date}`,
    `  changes ${String(row.changes)}`,
    rateLine("revert rate", row.revert_rate, row.reverted),
    `  unresolved reverts ${String(row.reverts_unresolved)}`,
    rateLine("evidence share", row.evidence_share, row.evidence_changes),
    rateLine("media evidence share", row.media_evidence_share, row.media_evidence_changes),
    ...groupLines(row, spec, ci),
    tokensLine(row, spec),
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
