import { evaluateLevels, levelTable, levelText } from "@aletha/core";
import { MetricsFailure, readSummary } from "../metrics/index.ts";

export interface LevelOptions {
  readonly ref: string;
  readonly until?: string;
  readonly window?: string;
  readonly minSample: string;
  readonly github?: string;
}

/**
 * `aletha level`: judges the row of `--until` that `aletha metrics summary` computes for the same
 * options against the level table and prints every level's criteria with status and measured
 * value, the reached level and the demotion rule; with `--github` the snapshot's line comes first.
 * Displays only: exit 0 whatever the levels say. A refusal of the reader goes to stderr unchanged
 * (its lines start with `metrics summary:` and name the shared option), exit 1. Read-only and
 * offline. Returns the exit code.
 */
export function runLevel(options: LevelOptions, cwd = process.cwd()): number {
  const table = levelTable();
  const input = {
    // The default `--until`: today in UTC.
    until: options.until ?? new Date().toISOString().slice(0, 10),
    // The default `--window`: the period the level table states.
    window: options.window ?? String(table.windowDays),
    days: "1",
    minSample: options.minSample,
  };
  try {
    const { rows, snapshot } = readSummary(options.ref, input, cwd, options.github ?? null);
    const row = rows[0];
    if (row === undefined) throw new Error("level: the summary of one day has no row");
    const text = levelText(evaluateLevels(table, row), row);
    process.stdout.write(snapshot === null ? `${text}\n` : `${snapshot.line}\n\n${text}\n`);
    return 0;
  } catch (error) {
    if (!(error instanceof MetricsFailure)) throw error;
    for (const line of error.lines) console.error(line);
    return 1;
  }
}
