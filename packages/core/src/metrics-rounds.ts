import { RoundsFileError, parseRoundsFile } from "./evidence-rounds.ts";
import { halfUp } from "./half-up.ts";
import type { RoundsLine } from "./evidence-rounds.ts";

// K-2 break rate per change (#612, #864): red stop rounds, red test runs and hand-overs from the
// rounds files (`rounds.jsonl`, docs/architecture/break-rate.md) of the passing bundles a change
// added or modified. Pure: the CLI reads the files at the change's commit and hands their text in.

/** The check id `aletha init` gives the test suite; a red one counts as a red test run. */
const TEST_CHECK_ID = "test";

/** A change's rounds, summed over the rounds files of its passing bundles. */
export interface ChangeRounds {
  /** Stop lines with verdict `red` or `handoff`. */
  readonly stopRed: number;
  /** Lines of either source whose `red` holds `TEST_CHECK_ID`. */
  readonly testRed: number;
  /** Stop lines with verdict `handoff`. */
  readonly handoff: number;
}

/** The lines of a rounds file's `text`; none for a file that is invalid. */
function roundsLines(text: string): RoundsLine[] {
  try {
    return parseRoundsFile(text);
  } catch (error) {
    if (error instanceof RoundsFileError) return [];
    throw error;
  }
}

/**
 * The rounds of a change from the texts of its bundles' rounds files, summed over every line of
 * every file. Null when no file holds a line: not measured, never zero. A file that
 * `parseRoundsFile` refuses counts as none.
 */
export function changeRounds(texts: readonly string[]): ChangeRounds | null {
  const lines = texts.flatMap(roundsLines);
  if (lines.length === 0) return null;
  const stops = lines.flatMap((line) => (line.source === "stop" ? [line] : []));
  return {
    stopRed: stops.filter(({ verdict }) => verdict !== "green").length,
    testRed: lines.filter(({ red }) => red.includes(TEST_CHECK_ID)).length,
    handoff: stops.filter(({ verdict }) => verdict === "handoff").length,
  };
}

/** The `stop_red_rounds`, `test_red_runs` and `handoff` cells of `metrics changes`; empty without. */
export function roundsCells(rounds: ChangeRounds | null) {
  return {
    stop_red_rounds: rounds === null ? "" : String(rounds.stopRed),
    test_red_runs: rounds === null ? "" : String(rounds.testRed),
    handoff: rounds === null ? "" : String(rounds.handoff),
  };
}

/** What a change line of `metrics changes --format text` adds for `rounds`; nothing without. */
export function roundsText(rounds: ChangeRounds | null | undefined): string {
  return rounds ? ` red_rounds=${String(rounds.stopRed)} test_red=${String(rounds.testRed)}` : "";
}

/**
 * The rounds line of `metrics changes --format text` over the `rounds` of its changes (`kind`
 * `change`): how many have rounds and their sums, or the `not measured:` line when none has.
 */
export function changesRoundsLine(rounds: readonly (ChangeRounds | null)[]): string {
  const measured = rounds.filter((entry): entry is ChangeRounds => entry !== null);
  if (measured.length === 0) {
    return "not measured: rounds (no change has a valid rounds file in a passing bundle)";
  }
  const sum = (key: keyof ChangeRounds) => measured.reduce((total, r) => total + r[key], 0);
  return `rounds: ${String(measured.length)} of ${String(rounds.length)} changes, ${String(sum("stopRed"))} red stop rounds, ${String(sum("testRed"))} red test runs, ${String(sum("handoff"))} hand-overs`;
}

/** The decimals of the break-rate columns of `metrics summary`, rounded half up (#868). */
export const ROUNDS_DECIMALS = { break_rate: 4, red_rounds_per_change: 2 } as const;

/** The break-rate columns of a summary window (`metrics summary`, #868). */
export interface WindowRounds {
  /** The window's changes with rounds; null for none: not measured, never zero. */
  readonly rounds_changes: number | null;
  /** Those of them with a red test run; null with `rounds_changes`. */
  readonly break_changes: number | null;
  /** `break_changes` over `rounds_changes`; null below `--min-sample` changes with rounds. */
  readonly break_rate: number | null;
  /** Their red stop rounds over their number; null below `--min-sample` of them. */
  readonly red_rounds_per_change: number | null;
}

/** The break-rate columns over the `rounds` of a window's changes (`kind` `change`). */
export function windowRounds(
  rounds: readonly (ChangeRounds | null)[],
  minSample: number,
): WindowRounds {
  const measured = rounds.filter((entry): entry is ChangeRounds => entry !== null);
  const n = measured.length;
  if (n === 0) {
    return {
      rounds_changes: null,
      break_changes: null,
      break_rate: null,
      red_rounds_per_change: null,
    };
  }
  const broken = measured.filter(({ testRed }) => testRed > 0).length;
  const stopRed = measured.reduce((sum, { stopRed: red }) => sum + red, 0);
  const enough = n >= minSample;
  return {
    rounds_changes: n,
    break_changes: broken,
    break_rate: enough ? halfUp(broken, n, ROUNDS_DECIMALS.break_rate) : null,
    red_rounds_per_change: enough
      ? halfUp(stopRed, n, ROUNDS_DECIMALS.red_rounds_per_change)
      : null,
  };
}

/**
 * The break-rate line of a `metrics summary` text block for `rounds` of a window with `changes`:
 * the rate with the changes with a red test run out of those with rounds and the red stop rounds
 * per change, `-` and why, or that no change in the window has rounds.
 */
export function windowRoundsLine(rounds: WindowRounds, changes: number, minSample: number) {
  const { rounds_changes: n, break_changes: broken, break_rate: rate } = rounds;
  const perChange = rounds.red_rounds_per_change;
  if (n === null || broken === null) {
    return "  not measured: break rate (no change in the window has a valid rounds file in a passing bundle)";
  }
  if (rate === null || perChange === null) {
    return `  break rate -, red stop rounds per change - (${String(n)} of ${String(changes)} changes with rounds data: below the minimum sample of ${String(minSample)} changes)`;
  }
  const fraction = `${String(broken)} of ${String(n)} changes with a red test run`;
  return `  break rate ${rate.toFixed(ROUNDS_DECIMALS.break_rate)} (${fraction}), red stop rounds per change ${perChange.toFixed(ROUNDS_DECIMALS.red_rounds_per_change)}`;
}
