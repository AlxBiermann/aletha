import { createHash } from "node:crypto";
import { evaluateLevels, levelTable, levelText, repoSignals, signalPaths } from "@aletha/core";
import type { LevelSignals } from "@aletha/core";
import { MetricsFailure, readSummary, readTreeFiles, readTreeTexts } from "../metrics/index.ts";

export interface LevelOptions {
  readonly ref: string;
  readonly until?: string;
  /** `--window`; the command's default is the level table's `windowDays`. */
  readonly window: string;
  /** `--min-sample`; the command's default is the level table's `minSample`. */
  readonly minSample: string;
  readonly github?: string;
}

/**
 * What the signals read of one tree: no file above 1 MiB (a contract file of this size is no file
 * the product wrote), at most 2000 files and 32 MiB in all, in the order of the commit's listing.
 * A file left out makes its signal say that its text was not read; nothing is read past the
 * bounds, whatever the judged repository holds.
 */
const SIGNAL_TEXT_BOUNDS = { fileBytes: 1024 * 1024, totalBytes: 32 * 1024 * 1024, files: 2000 };

/** The sha256 of a text as UTF-8: for a file that is valid UTF-8, the hash of its bytes. */
function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * The repository signals of the tree of commit `sha` in the repository at `cwd`: the paths come
 * from the commit's listing, the texts from its blobs. The working directory is never read.
 */
function signalsAt(sha: string, cwd: string): LevelSignals {
  const files = readTreeFiles(sha, cwd);
  const paths = files.map((file) => file.path);
  const texts = readTreeTexts(files, signalPaths(paths), cwd, SIGNAL_TEXT_BOUNDS);
  return repoSignals({ paths, texts }, sha256);
}

/**
 * `aletha level`: judges the row of `--until` that `aletha metrics summary` computes for the same
 * options, and the repository signals of the tree of the commit `--ref` names, against the level
 * table and prints every level's criteria with status and measured value, the reached level, the
 * demotion rule and what each signal does not show; with `--github` the snapshot's line comes
 * first. `--min-sample` above the table's `minSample` raises the smallest sample a rate is judged
 * from; a lower one changes the row's rates only, never the table's rule. Displays only: exit 0
 * whatever the levels say. A refusal of the reader goes to stderr unchanged (its lines start with
 * `metrics summary:` and name the shared option), exit 1. Read-only and offline. Returns the exit
 * code.
 */
export function runLevel(options: LevelOptions, cwd = process.cwd()): number {
  const input = {
    // The default `--until`: today in UTC.
    until: options.until ?? new Date().toISOString().slice(0, 10),
    window: options.window,
    days: "1",
    minSample: options.minSample,
  };
  try {
    const summary = readSummary(options.ref, input, cwd, options.github ?? null);
    const { snapshot } = summary;
    const row = summary.rows[0];
    if (row === undefined) throw new Error("level: the summary of one day has no row");
    const builtIn = levelTable();
    const table = { ...builtIn, minSample: Math.max(builtIn.minSample, summary.spec.minSample) };
    const text = levelText(evaluateLevels(table, row, signalsAt(summary.sha, cwd)), row);
    process.stdout.write(snapshot === null ? `${text}\n` : `${snapshot.line}\n\n${text}\n`);
    return 0;
  } catch (error) {
    if (!(error instanceof MetricsFailure)) throw error;
    for (const line of error.lines) console.error(line);
    return 1;
  }
}
