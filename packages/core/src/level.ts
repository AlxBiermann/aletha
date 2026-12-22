import { RATE_SAMPLES } from "./level-table.ts";
import type {
  CriterionMeasure,
  LevelColumn,
  LevelCriterion,
  LevelMeasure,
  LevelTable,
} from "./level-table.ts";
import { SUMMARY_DECIMALS } from "./metrics-summary.ts";
import type { SummaryRow } from "./metrics-summary.ts";
import { effectiveLines } from "./level-effective.ts";
import type { EffectiveLevel } from "./level-effective.ts";
import { SIGNAL_LIMITS } from "./repo-signals.ts";
import type { RepoSignal, SignalResult } from "./repo-signals.ts";

// K-1 maturity levels, the judgement: one row of `metrics summary` and the repository signals of
// one tree against the level table of `level-table.ts`. Pure. Values are compared as the row
// holds them (rates rounded to four decimals), so the level and `metrics summary` cannot
// disagree; the text is rendered from the evaluation, so it cannot disagree with it either.

/**
 * `not measured`: no measurement is defined, the row's column or its sample is empty, or the
 * signals were not read.
 */
export type CriterionStatus = "met" | "open" | "not measured";

/** What `repoSignals` returned for one tree. */
export type LevelSignals = Readonly<Record<RepoSignal, SignalResult>>;

/** The sample of a rate that is below the table's `minSample`: the count, its column, the rule. */
export interface SmallSample {
  readonly column: LevelColumn;
  readonly value: number;
  readonly needs: number;
}

/**
 * One criterion judged. `value` is the row's column or the signal's value, `null` when not
 * measured. `smallSample` is set when the criterion is open because its rate rests on too few:
 * then `value` (the rate, or `null` for an empty one) decided nothing. `detail` is the signal's
 * one line, `null` for a column and for a signal that was not read.
 */
export interface CriterionResult extends LevelCriterion {
  readonly status: CriterionStatus;
  readonly value: number | null;
  readonly smallSample: SmallSample | null;
  readonly detail: string | null;
}

/** One level judged: met when it has criteria and all of them are met. */
export interface LevelResult {
  readonly level: number;
  readonly name: string;
  readonly unlocks: readonly string[];
  readonly criteria: readonly CriterionResult[];
  readonly met: boolean;
}

/**
 * One trigger of the demotion rule judged: `not measured` when its column or its sample is empty,
 * `sample too small` when its rate rests on fewer than the table's `minSample`. Only `triggered`
 * holds.
 */
export interface TriggerResult extends LevelMeasure {
  readonly status: "triggered" | "not triggered" | "not measured" | "sample too small";
  readonly value: number | null;
}

/** The demotion rule judged: triggered when one trigger is. */
export interface DemotionResult {
  readonly to: number;
  readonly triggered: boolean;
  readonly triggers: readonly TriggerResult[];
}

/** What `evaluateLevels` returns. */
export interface LevelEvaluation {
  readonly windowDays: number;
  readonly levels: readonly LevelResult[];
  /** The highest level met together with every level below it; `null` when level 0 is not. */
  readonly reached: number | null;
  /** Whether the triggered demotion rule lowered `reached`. */
  readonly capped: boolean;
  /**
   * `reached` without the criteria whose source was not read (`SignalResult.unread`), which files
   * stand in for: what the level in force may rest on. Never above `reached`.
   */
  readonly assured: number | null;
  /** Why a source was not read; null when every one was. */
  readonly unread: string | null;
  readonly demotion: DemotionResult;
  /** Per signal the table reads, in its order, what the signal does not show; empty when unread. */
  readonly signalLimits: Readonly<Partial<Record<RepoSignal, string>>>;
}

/** Whether `value <op> threshold` holds. */
function holds(value: number, measure: CriterionMeasure): boolean {
  switch (measure.op) {
    case ">=":
      return value >= measure.threshold;
    case "<=":
      return value <= measure.threshold;
    case "<":
      return value < measure.threshold;
    case ">":
      return value > measure.threshold;
  }
}

/** What a criterion is judged on: the row, the signals (`null`: not read), the table's rule. */
interface Inputs {
  readonly row: SummaryRow;
  readonly signals: LevelSignals | null;
  readonly minSample: number;
}

/**
 * The sample `column` is a rate of, judged by the rule: `enough` also for a column that is no
 * rate, `empty` when the sample's column is, else the sample that is too small.
 */
function sampleOf(
  column: LevelColumn,
  { row, minSample }: Inputs,
): SmallSample | "enough" | "empty" {
  const sample = RATE_SAMPLES[column];
  if (sample === undefined) return "enough";
  const value = row[sample];
  if (value === null) return "empty";
  return value < minSample ? { column: sample, value, needs: minSample } : "enough";
}

function judgeColumn(
  criterion: LevelCriterion,
  measure: LevelMeasure,
  inputs: Inputs,
): CriterionResult {
  const judged = { ...criterion, smallSample: null, detail: null };
  const value = inputs.row[measure.reads];
  const sample = sampleOf(measure.reads, inputs);
  if (sample === "empty" || (sample === "enough" && value === null)) {
    return { ...judged, status: "not measured", value: null };
  }
  if (sample !== "enough") return { ...judged, status: "open", value, smallSample: sample };
  return { ...judged, status: value !== null && holds(value, measure) ? "met" : "open", value };
}

function judgeCriterion(criterion: LevelCriterion, inputs: Inputs): CriterionResult {
  const measure = criterion.measure;
  const unmeasured = { ...criterion, value: null, smallSample: null, detail: null };
  if (measure === null) return { ...unmeasured, status: "not measured" };
  if ("reads" in measure) return judgeColumn(criterion, measure, inputs);
  if (inputs.signals === null) return { ...unmeasured, status: "not measured" };
  const { value, detail } = inputs.signals[measure.signal];
  return { ...unmeasured, status: holds(value, measure) ? "met" : "open", value, detail };
}

function judgeTrigger(trigger: LevelMeasure, inputs: Inputs): TriggerResult {
  const value = inputs.row[trigger.reads];
  const sample = sampleOf(trigger.reads, inputs);
  if (sample === "empty") return { ...trigger, status: "not measured", value: null };
  if (sample !== "enough") return { ...trigger, status: "sample too small", value };
  if (value === null) return { ...trigger, status: "not measured", value };
  return { ...trigger, status: holds(value, trigger) ? "triggered" : "not triggered", value };
}

/** The highest level met together with every level below it; `null` when the lowest is not. */
function highestReached(levels: readonly LevelResult[]): number | null {
  let reached: number | null = null;
  for (const level of levels) {
    if (!level.met) break;
    reached = level.level;
  }
  return reached;
}

/** Why the source of `criterion` was not read; null when it was, or when no signal was read. */
function unreadOf({ measure }: LevelCriterion, signals: LevelSignals | null): string | null {
  if (measure === null || !("signal" in measure)) return null;
  return signals?.[measure.signal].unread ?? null;
}

/** What each signal the table's criteria read does not show; none when no signal was read. */
function limitsOf(
  levels: readonly LevelResult[],
  signals: LevelSignals | null,
): LevelEvaluation["signalLimits"] {
  const limits: Partial<Record<RepoSignal, string>> = {};
  if (signals === null) return limits;
  for (const { measure } of levels.flatMap((level) => level.criteria)) {
    if (measure === null || !("signal" in measure)) continue;
    limits[measure.signal] = signals[measure.signal].limit ?? SIGNAL_LIMITS[measure.signal];
  }
  return limits;
}

/**
 * Judges `row`, one day of `metrics summary`, and `signals`, what `repoSignals` returned for the
 * judged tree (`null` when no tree was read: every signal criterion is then not measured), against
 * `table`. A rate over fewer than `table.minSample` (`RATE_SAMPLES`) meets no criterion and
 * triggers no demotion. A level without criteria is never met, so it is never reached. A triggered
 * demotion rule caps the reached level at its target.
 */
export function evaluateLevels(
  table: LevelTable,
  row: SummaryRow,
  signals: LevelSignals | null,
): LevelEvaluation {
  const inputs = { row, signals, minSample: table.minSample };
  const levels = table.levels.map((level): LevelResult => {
    const criteria = level.criteria.map((criterion) => judgeCriterion(criterion, inputs));
    const met = criteria.length > 0 && criteria.every((criterion) => criterion.status === "met");
    return { level: level.level, name: level.name, unlocks: level.unlocks, criteria, met };
  });
  const triggers = table.demotion.when.map((trigger) => judgeTrigger(trigger, inputs));
  const triggered = triggers.some((trigger) => trigger.status === "triggered");
  const cap = (level: number | null) =>
    triggered && level !== null ? Math.min(level, table.demotion.to) : level;
  const uncapped = highestReached(levels);
  const reached = cap(uncapped);
  const unread = levels.flatMap(({ criteria }) =>
    criteria.flatMap((criterion) => unreadOf(criterion, signals) ?? []),
  );
  const assured = levels.map((level) => ({
    ...level,
    met: level.met && level.criteria.every((criterion) => unreadOf(criterion, signals) === null),
  }));
  return {
    windowDays: table.windowDays,
    levels,
    reached,
    capped: reached !== uncapped,
    assured: cap(highestReached(assured)),
    unread: unread[0] ?? null,
    demotion: { to: table.demotion.to, triggered, triggers },
    signalLimits: limitsOf(levels, signals),
  };
}

/** A value as `metrics summary` prints its column. */
function printed(column: LevelColumn, value: number): string {
  const decimals = SUMMARY_DECIMALS[column];
  return decimals === undefined ? String(value) : value.toFixed(decimals);
}

/** The days of the window `row` was computed over, and its first day; it ends on `row.date`. */
export function levelWindow(evaluation: LevelEvaluation, row: SummaryRow) {
  const days = row.window_days ?? evaluation.windowDays;
  const end = Date.parse(`${row.date}T00:00:00Z`);
  return { days, start: new Date(end - (days - 1) * 86_400_000).toISOString().slice(0, 10) };
}

/**
 * What was measured for `criterion`, with what it needs: the part of its line in `levelText` after
 * the text. The cockpit shows the same words, so page and text cannot disagree.
 */
export function criterionReading(criterion: CriterionResult): string {
  const { measure, value, smallSample: small } = criterion;
  if (measure === null) return "no measurement defined";
  const needs = `(needs ${measure.op} ${String(measure.threshold)})`;
  if ("signal" in measure) {
    return criterion.detail === null || value === null
      ? `${measure.signal} not read ${needs}`
      : `${measure.signal} ${String(value)} ${needs}: ${criterion.detail}`;
  }
  if (small !== null) {
    return `sample too small: ${small.column} ${String(small.value)} (needs >= ${String(small.needs)})`;
  }
  return value === null
    ? `${measure.reads} is empty ${needs}`
    : `${measure.reads} ${printed(measure.reads, value)} ${needs}`;
}

function criterionLine(criterion: CriterionResult): string {
  return `  [${criterion.status}] ${criterion.text}: ${criterionReading(criterion)}`;
}

function levelLines(level: LevelResult): string[] {
  const met = level.criteria.filter((criterion) => criterion.status === "met").length;
  const count =
    level.criteria.length === 0
      ? "no criteria defined"
      : `${String(met)} of ${String(level.criteria.length)} criteria met`;
  const unlocks = level.unlocks.length === 0 ? "" : `; unlocks ${level.unlocks.join(", ")}`;
  return [
    `level ${String(level.level)} ${level.name}: ${count}${unlocks}`,
    ...level.criteria.map(criterionLine),
  ];
}

function reachedLine(evaluation: LevelEvaluation): string {
  const level = evaluation.levels.find((candidate) => candidate.level === evaluation.reached);
  if (level === undefined) return "reached: none (level 0 is open)";
  const capped = evaluation.capped ? " (capped by the demotion rule)" : "";
  return `reached: level ${String(level.level)} ${level.name}${capped}`;
}

/** What was measured for `trigger` of the demotion rule, as `levelText` prints it. */
export function triggerReading(trigger: TriggerResult): string {
  if (trigger.status === "sample too small") return `${trigger.reads} sample too small`;
  if (trigger.value === null) return `${trigger.reads} not measured`;
  const value = `${trigger.reads} ${printed(trigger.reads, trigger.value)}`;
  return trigger.status === "triggered"
    ? `${value} ${trigger.op} ${String(trigger.threshold)}`
    : value;
}

function demotionLine(demotion: DemotionResult): string {
  const verdict = demotion.triggered ? "triggered" : "not triggered";
  const triggers = demotion.triggers.map(triggerReading).join("; ");
  return `demotion to level ${String(demotion.to)}: ${verdict} (${triggers})`;
}

/** `signalLimits`, one line each, under a line that says what a signal is; nothing when empty. */
function signalLimitLines({ signalLimits }: LevelEvaluation): string[] {
  const limits = Object.entries(signalLimits);
  if (limits.length === 0) return [];
  return [
    "repository signals are files at the judged commit; not shown:",
    ...limits.map(([signal, limit]) => `  ${signal}: ${limit}`),
  ];
}

/**
 * The evaluation as text: the row's window, then per level a line and exactly one line per
 * criterion (status first, then the measured value, a rate's sample when it is too small, or the
 * signal's value and detail), the reached level, the level in force (`effective`, of the same
 * evaluation) and the demotion rule, and for the signals that were read one line each that says
 * what a signal does not show. `row` is the row `evaluation` was computed from.
 */
export function levelText(
  evaluation: LevelEvaluation,
  row: SummaryRow,
  effective: EffectiveLevel,
): string {
  const { days, start } = levelWindow(evaluation, row);
  const criteria = evaluation.levels.flatMap((level) => level.criteria);
  const emptyColumn = criteria.some(
    ({ measure, status }) => measure !== null && "reads" in measure && status === "not measured",
  );
  const changes =
    row.changes === null
      ? "changes not measured"
      : `${String(row.changes)} ${row.changes === 1 ? "change" : "changes"}`;
  return [
    `${row.date}: ${String(days)} ${days === 1 ? "day" : "days"}, ${start} to ${row.date}, ${changes}`,
    ...evaluation.levels.flatMap(levelLines),
    reachedLine(evaluation),
    ...effectiveLines(effective),
    demotionLine(evaluation.demotion),
    ...(emptyColumn
      ? ["empty columns: `aletha metrics summary` with the same options says why"]
      : []),
    ...signalLimitLines(evaluation),
  ].join("\n");
}
