import type { LevelColumn, LevelCriterion, LevelMeasure, LevelTable } from "./level-table.ts";
import { SUMMARY_DECIMALS } from "./metrics-summary.ts";
import type { SummaryRow } from "./metrics-summary.ts";

// K-1 maturity levels, the judgement: one row of `metrics summary` against the level table of
// `level-table.ts`. Pure. Values are compared as the row holds them (rates rounded to four
// decimals), so the level and `metrics summary` cannot disagree; the text is rendered from the
// evaluation, so it cannot disagree with it either.

/** `not measured`: no measurement is defined, or the row's column is empty. */
export type CriterionStatus = "met" | "open" | "not measured";

/** One criterion judged; `value` is the row's column, `null` when not measured. */
export interface CriterionResult extends LevelCriterion {
  readonly status: CriterionStatus;
  readonly value: number | null;
}

/** One level judged: met when it has criteria and all of them are met. */
export interface LevelResult {
  readonly level: number;
  readonly name: string;
  readonly unlocks: readonly string[];
  readonly criteria: readonly CriterionResult[];
  readonly met: boolean;
}

/** One trigger of the demotion rule judged; `not measured` when its column is empty. */
export interface TriggerResult extends LevelMeasure {
  readonly status: "triggered" | "not triggered" | "not measured";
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
  readonly demotion: DemotionResult;
}

/** Whether `value <op> threshold` holds. */
function holds(value: number, measure: LevelMeasure): boolean {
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

function judgeCriterion(criterion: LevelCriterion, row: SummaryRow): CriterionResult {
  const value = criterion.measure === null ? null : row[criterion.measure.reads];
  if (criterion.measure === null || value === null) {
    return { ...criterion, status: "not measured", value: null };
  }
  return { ...criterion, status: holds(value, criterion.measure) ? "met" : "open", value };
}

function judgeTrigger(trigger: LevelMeasure, row: SummaryRow): TriggerResult {
  const value = row[trigger.reads];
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

/**
 * Judges `row`, one day of `metrics summary`, against `table`. A level without criteria is never
 * met, so it is never reached. A triggered demotion rule caps the reached level at its target.
 */
export function evaluateLevels(table: LevelTable, row: SummaryRow): LevelEvaluation {
  const levels = table.levels.map((level): LevelResult => {
    const criteria = level.criteria.map((criterion) => judgeCriterion(criterion, row));
    const met = criteria.length > 0 && criteria.every((criterion) => criterion.status === "met");
    return { level: level.level, name: level.name, unlocks: level.unlocks, criteria, met };
  });
  const triggers = table.demotion.when.map((trigger) => judgeTrigger(trigger, row));
  const triggered = triggers.some((trigger) => trigger.status === "triggered");
  const uncapped = highestReached(levels);
  const capped = triggered && uncapped !== null && uncapped > table.demotion.to;
  return {
    windowDays: table.windowDays,
    levels,
    reached: capped ? table.demotion.to : uncapped,
    capped,
    demotion: { to: table.demotion.to, triggered, triggers },
  };
}

/** A value as `metrics summary` prints its column. */
function printed(column: LevelColumn, value: number): string {
  const decimals = SUMMARY_DECIMALS[column];
  return decimals === undefined ? String(value) : value.toFixed(decimals);
}

/** The first day of the window of `days` days that ends on `date`. */
function windowStart(date: string, days: number): string {
  const end = Date.parse(`${date}T00:00:00Z`);
  return new Date(end - (days - 1) * 86_400_000).toISOString().slice(0, 10);
}

function criterionLine(criterion: CriterionResult): string {
  const head = `  [${criterion.status}] ${criterion.text}:`;
  const measure = criterion.measure;
  if (measure === null) return `${head} no measurement defined`;
  const needs = `(needs ${measure.op} ${String(measure.threshold)})`;
  return criterion.value === null
    ? `${head} ${measure.reads} is empty ${needs}`
    : `${head} ${measure.reads} ${printed(measure.reads, criterion.value)} ${needs}`;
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

function triggerText(trigger: TriggerResult): string {
  if (trigger.value === null) return `${trigger.reads} not measured`;
  const value = `${trigger.reads} ${printed(trigger.reads, trigger.value)}`;
  return trigger.status === "triggered"
    ? `${value} ${trigger.op} ${String(trigger.threshold)}`
    : value;
}

function demotionLine(demotion: DemotionResult): string {
  const verdict = demotion.triggered ? "triggered" : "not triggered";
  const triggers = demotion.triggers.map(triggerText).join("; ");
  return `demotion to level ${String(demotion.to)}: ${verdict} (${triggers})`;
}

/**
 * The evaluation as text: the row's window, then per level a line and exactly one line per
 * criterion (status first, then the measured value), the reached level and the demotion rule.
 * `row` is the row `evaluation` was computed from.
 */
export function levelText(evaluation: LevelEvaluation, row: SummaryRow): string {
  const days = row.window_days ?? evaluation.windowDays;
  const emptyColumn = evaluation.levels.some((level) =>
    level.criteria.some((criterion) => criterion.measure !== null && criterion.value === null),
  );
  const changes =
    row.changes === null
      ? "changes not measured"
      : `${String(row.changes)} ${row.changes === 1 ? "change" : "changes"}`;
  return [
    `${row.date}: ${String(days)} ${days === 1 ? "day" : "days"}, ${windowStart(row.date, days)} to ${row.date}, ${changes}`,
    ...evaluation.levels.flatMap(levelLines),
    reachedLine(evaluation),
    demotionLine(evaluation.demotion),
    ...(emptyColumn
      ? ["empty columns: `aletha metrics summary` with the same options says why"]
      : []),
  ].join("\n");
}
