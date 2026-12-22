import { halfUp } from "./half-up.ts";
import {
  CORRECTIONS_PATH,
  CorrectionError,
  MIN_OCCURRENCES,
  isReservedClass,
  namesEnforcer,
  occurrenceOf,
  parseCorrectionQueue,
} from "./correction.ts";
import type { Correction } from "./correction.ts";
import { pointAtDay } from "./metrics-baseline.ts";
import { nearestRank } from "./metrics-lead-time.ts";
import { printable } from "./policy.ts";

// The PRD goal "corrections become structure": the days from the second equal correction to the
// check that prevents it, read from the history of the correction queue. Pure: the CLI reads the
// versions from git. The definition is in `docs/architecture/metrics.md`, "Days to a check".

/** The PRD's target: a class without a check for longer than this many days is named. */
const TARGET_DAYS = 7;

export const ENFORCE_DECIMALS = { enforce_days_p50: 1 } as const;

/** One version of the queue on the first-parent history; `text` null: removed or not readable. */
interface QueueVersion {
  /** `YYYY-MM-DDTHH:MM:SSZ`. */
  readonly committedAt: string;
  readonly text: string | null;
}

/** A class of one version with at least `MIN_OCCURRENCES` distinct occurrences. */
interface RepeatedClass {
  readonly name: string;
  /** The `date` of its second distinct occurrence. */
  readonly since: string;
  /** An entry names a rule. Without a check on the history, that rule is prose. */
  readonly ruled: boolean;
}

/** What the history of the queue says: `queueHistory`. */
export interface QueueHistory {
  /** Per version, oldest first, its repeated classes; null for a version that is no valid queue. */
  readonly points: readonly {
    readonly committedAt: string;
    readonly classes: readonly RepeatedClass[] | null;
  }[];
  /** Per class, when the first commit landed in which an entry names a check. */
  readonly enforcedAt: ReadonlyMap<string, string>;
}

/** The entries of a queue text; null when it does not parse. */
function entriesOf(text: string): Correction[] | null {
  try {
    return parseCorrectionQueue(text);
  } catch (error) {
    if (error instanceof CorrectionError) return null;
    throw error;
  }
}

const byDate = (a: Correction, b: Correction) => Date.parse(a.date) - Date.parse(b.date);

/** The repeated classes of `entries`, by name; the reserved classes are never among them. */
function repeatedClasses(entries: readonly Correction[]): RepeatedClass[] {
  const byClass = new Map<string, Correction[]>();
  for (const entry of entries) {
    if (isReservedClass(entry.class)) continue;
    byClass.set(entry.class, [...(byClass.get(entry.class) ?? []), entry]);
  }
  return [...byClass].flatMap(([name, own]) => {
    const seen = new Set<string>();
    for (const { date, source } of own.sort(byDate)) {
      seen.add(occurrenceOf(source).key);
      if (seen.size < MIN_OCCURRENCES) continue;
      return [{ name, since: date, ruled: own.some(({ rule }) => rule !== null) }];
    }
    return [];
  });
}

/** The history of the queue from its `versions`, oldest first, each read once. */
export function queueHistory(versions: Iterable<QueueVersion>): QueueHistory {
  const points = [];
  const enforcedAt = new Map<string, string>();
  for (const { committedAt, text } of versions) {
    const entries = text === null ? null : entriesOf(text);
    points.push({ committedAt, classes: entries === null ? null : repeatedClasses(entries) });
    for (const { class: name, rule } of entries ?? []) {
      if (namesEnforcer(rule) && !enforcedAt.has(name)) enforcedAt.set(name, committedAt);
    }
  }
  return { points, enforcedAt };
}

// Presentation metadata travels with the row, never as a CSV or JSON column.
const COVERAGE = Symbol("correction coverage");
export interface CorrectionCoverage {
  readonly [COVERAGE]?: {
    /** The repeated classes without a check and without any rule for more than `TARGET_DAYS`. */
    readonly waiting: readonly string[];
    /** Those whose only rule is prose. */
    readonly prose: readonly string[];
  };
}

/** The columns of a summary window; both null without a class that got its check in it. */
export interface WindowCorrections {
  /** The repeated classes whose check landed in the window. */
  readonly classes_enforced: number | null;
  /** Nearest-rank median of the days from the second occurrence to that check. */
  readonly enforce_days_p50: number | null;
}

const NONE: WindowCorrections = { classes_enforced: null, enforce_days_p50: null };

/** The days from the start of the UTC day `since` to the instant `at`; 0 when the check was first. */
function daysTo(since: string, at: string): number {
  const seconds = Math.floor((Date.parse(at) - Date.parse(since)) / 1000);
  return halfUp(Math.max(0, seconds), 86_400, ENFORCE_DECIMALS.enforce_days_p50);
}

/** The classes `classes` on the day `day`: those with a check by then, and those without. */
function byCheck(classes: readonly RepeatedClass[], history: QueueHistory, day: string) {
  const enforced: { readonly since: string; readonly at: string }[] = [];
  const open: RepeatedClass[] = [];
  for (const repeated of classes) {
    const at = history.enforcedAt.get(repeated.name);
    if (at === undefined || at.slice(0, 10) > day) open.push(repeated);
    else enforced.push({ since: repeated.since, at });
  }
  return { enforced, open };
}

/** The classes of `open` that wait for more than `TARGET_DAYS` on `day`, by name. */
function coverageOf(open: readonly RepeatedClass[], day: string): CorrectionCoverage {
  const late = open.filter(
    ({ since }) => Date.parse(day) - Date.parse(since) > TARGET_DAYS * 86_400_000,
  );
  const names = (ruled: boolean) =>
    late.flatMap((repeated) => (repeated.ruled === ruled ? [repeated.name] : [])).sort();
  return { [COVERAGE]: { waiting: names(false), prose: names(true) } };
}

/**
 * The correction columns of the window from `first` to `day`, on the queue as of the end of `day`.
 * A class counts on the day its first check landed: the median says how long the classes enforced
 * in the window had waited, and the coverage names those that still wait, so that work left undone
 * is not hidden by a good number. `history` null: the queue was not read.
 */
export function windowCorrections(
  history: QueueHistory | null,
  first: string,
  day: string,
): WindowCorrections & CorrectionCoverage {
  if (history === null) return NONE;
  const classes = pointAtDay(history.points, day)?.classes ?? null;
  if (classes === null) return NONE;
  const { enforced, open } = byCheck(classes, history, day);
  const coverage = coverageOf(open, day);
  const days = enforced
    .filter(({ at }) => at.slice(0, 10) >= first)
    .map(({ since, at }) => daysTo(since, at));
  if (days.length === 0) return { ...NONE, ...coverage };
  return { classes_enforced: days.length, enforce_days_p50: nearestRank(days, 50), ...coverage };
}

const classesText = (names: readonly string[]) =>
  `${String(names.length)} ${names.length === 1 ? "class" : "classes"}`;

/**
 * The correction line of a `metrics summary` text block: the median with its count, or why there is
 * none, then the classes that wait longer than `TARGET_DAYS` days, by name.
 */
export function windowCorrectionsLine(row: WindowCorrections & CorrectionCoverage, day: string) {
  const coverage = row[COVERAGE];
  if (coverage === undefined) {
    return `  not measured: days to a check (no readable ${CORRECTIONS_PATH} at the last change on or before ${day})`;
  }
  const { classes_enforced: enforced, enforce_days_p50: median } = row;
  const head =
    enforced === null || median === null
      ? "  not measured: days to a check (no repeated correction class got its check in the window)"
      : `  days to a check p50 ${median.toFixed(ENFORCE_DECIMALS.enforce_days_p50)} (${enforced === 1 ? "1 correction class" : `${String(enforced)} correction classes`} enforced in the window)`;
  const late = `for more than ${String(TARGET_DAYS)} days`;
  const { waiting, prose } = coverage;
  return [
    head,
    ...(waiting.length === 0
      ? []
      : [`${classesText(waiting)} waiting ${late}: ${waiting.map(printable).join(", ")}`]),
    ...(prose.length === 0
      ? []
      : [
          `${classesText(prose)} with a prose rule only ${late}: ${prose.map(printable).join(", ")}`,
        ]),
  ].join("; ");
}
