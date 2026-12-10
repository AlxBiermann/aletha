import { RoundsFileError, parseRoundsFile } from "./evidence-rounds.ts";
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
