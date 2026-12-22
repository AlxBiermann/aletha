import { halfUp } from "./half-up.ts";
import { baselineAtDay } from "./metrics-baseline.ts";
import type { BaselinePoint } from "./metrics-baseline.ts";
import { ciCounts, ciGap, ciMinutes, ciMinutesGap, windowSeconds } from "./metrics-ci.ts";
import type { CiData } from "./metrics-ci.ts";
import { ENFORCE_DECIMALS, windowCorrections } from "./metrics-corrections.ts";
import type { CorrectionCoverage, QueueHistory } from "./metrics-corrections.ts";
import { changesLeadTime, nearestRank } from "./metrics-lead-time.ts";
import { dayOf, revertsByTarget, standingReverts } from "./metrics-reverts.ts";
import type { RevertsByTarget } from "./metrics-reverts.ts";
import { ROUNDS_DECIMALS, windowRounds } from "./metrics-rounds.ts";
import { COST_DECIMALS, windowTokens } from "./metrics-tokens.ts";
import type { TokenCoverage } from "./metrics-tokens.ts";
import { TRUST_DECIMALS, windowTrust } from "./metrics-trust.ts";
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
  "rounds_changes",
  "break_changes",
  "break_rate",
  "red_rounds_per_change",
  "baseline_violations",
  "trust_changes",
  "trust_sample",
  "trust_rate",
  "classes_enforced",
  "enforce_days_p50",
] as const;

export type SummaryColumn = (typeof SUMMARY_COLUMNS)[number];

/** One day of the summary: `date` (`YYYY-MM-DD`), every other column a number or null. */
export type SummaryRow = { readonly date: string } & TokenCoverage &
  CorrectionCoverage &
  Readonly<Record<Exclude<SummaryColumn, "date">, number | null>>;

/**
 * The JSON schemas of `aletha metrics summary --format json`: each schema number with the number
 * of leading `SUMMARY_COLUMNS` its rows hold, oldest first. Each appended column gets a new schema
 * number, so a strict reader that pins one (`--schema <n>`) keeps the shape it knows.
 */
export const SUMMARY_SCHEMAS: readonly { readonly schema: number; readonly columns: number }[] = [
  { schema: 1, columns: 19 },
  { schema: 2, columns: 21 },
  { schema: 3, columns: 25 },
  { schema: 4, columns: 26 },
  { schema: 5, columns: 29 },
  { schema: 6, columns: 31 },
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
  ...ROUNDS_DECIMALS,
  ...TRUST_DECIMALS,
  ...ENFORCE_DECIMALS,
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
  return halfUp(numerator, denominator, 4);
}

/** The per-change rows, per SHA the reverts that target it, and the lead times of the changes. */
interface History {
  readonly rows: readonly ChangeRow[];
  readonly byTarget: RevertsByTarget;
  readonly leadTimes: ChangesLeadTime;
}

/** The git-measured columns of the window `[first, day]`. */
function measuredRow(history: History, first: string, day: string, minSample: number) {
  const inWindow = history.rows.filter((row) => first <= dayOf(row) && dayOf(row) <= day);
  const changes = inWindow.filter(({ kind }) => kind === "change");
  const count = (keep: (row: ChangeRow) => boolean) => changes.filter(keep).length;
  const reverted = count(({ commit }) => standingReverts(commit, day, history.byTarget).length > 0);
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
    ...windowTokens(
      changes.map(({ tokens }) => tokens ?? null),
      minSample,
    ),
    ...windowRounds(
      changes.map(({ rounds }) => rounds ?? null),
      minSample,
    ),
  };
}

/** The columns git cannot fill: null until a GitHub snapshot fills them. */
export const UNMEASURED = {
  ci_runs: null,
  ci_flaky_runs: null,
  flake_rate: null,
  lead_time_n: null,
  lead_time_p50_hours: null,
  lead_time_p90_hours: null,
  ci_minutes: null,
  ci_minutes_per_change: null,
} as const;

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

/** What the rows read from the history of two files, independent of the window. */
export interface FileHistories {
  /** The changes of `.aletha/baseline.json`, oldest first. */
  readonly baselines?: readonly BaselinePoint[];
  readonly corrections?: QueueHistory;
}

/**
 * The summary of `rows` (the per-change rows of a first-parent history, any order): one row per
 * day from `until − days + 1` to `until`, oldest first, each over the `window` UTC days ending
 * with it. Changes merged after a day never count for it. `ci` (from a GitHub snapshot) fills the
 * flake-rate, lead-time, CI-minutes and trust columns, `files` the
 * baseline and correction columns.
 */
export function summaryRows(
  rows: readonly ChangeRow[],
  spec: SummarySpec,
  ci: CiData | null = null,
  { baselines = [], corrections }: FileHistories = {},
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
      ...flakeColumns(ci, first, date, spec.minSample),
      ...leadTimeColumns(history, ci, { first, day: date }, spec.minSample),
      ...minutesColumns(ci, { first, day: date }, measured.changes, spec.minSample),
      baseline_violations: baselineAtDay(baselines, date),
      ...windowTrust(history, ci, { first, day: date }, spec.minSample),
      ...windowCorrections(corrections ?? null, first, date),
    };
  });
}

/** The CSV cell of `column` in `row`: empty for null, fixed decimals for rates. */
export function cell(row: SummaryRow, column: SummaryColumn): string {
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
