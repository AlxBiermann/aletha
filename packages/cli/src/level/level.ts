import { createHash } from "node:crypto";
import {
  evaluateLevels,
  levelJson,
  levelTable,
  levelText,
  repoSignals,
  signalPaths,
  withRequiredChecks,
} from "@aletha/core";
import type { LevelEvaluation, LevelSignals, SummaryRow } from "@aletha/core";
import {
  MetricsFailure,
  TREE_TEXT_BOUNDS,
  readSummary,
  readTreeFiles,
  readTreeTexts,
} from "../metrics/index.ts";
import type { Summary } from "../metrics/index.ts";

/** The output formats of `aletha level`. */
export const LEVEL_FORMATS = ["text", "json"] as const;

export interface LevelOptions {
  readonly ref: string;
  readonly until?: string;
  /** `--window`; the command's default is the level table's `windowDays`. */
  readonly window: string;
  /** `--min-sample`; the command's default is the level table's `minSample`. */
  readonly minSample: string;
  readonly github?: string;
  readonly format: (typeof LEVEL_FORMATS)[number];
}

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
  const texts = readTreeTexts(files, signalPaths(paths), cwd, TREE_TEXT_BOUNDS);
  return repoSignals({ paths, texts }, sha256);
}

/** The levels of `row` and of the tree and the snapshot `summary` was read from. */
function judge({ sha, spec, snapshot }: Summary, row: SummaryRow, cwd: string): LevelEvaluation {
  const builtIn = levelTable();
  const table = { ...builtIn, minSample: Math.max(builtIn.minSample, spec.minSample) };
  const required = snapshot === null ? null : snapshot.requiredChecks;
  return evaluateLevels(table, row, withRequiredChecks(signalsAt(sha, cwd), required));
}

/** The output of `evaluation` in `format`; text starts with the snapshot's line, when given. */
function render(
  evaluation: LevelEvaluation,
  row: SummaryRow,
  snapshot: string | null,
  format: LevelOptions["format"],
): string {
  if (format === "json") return levelJson(evaluation, row, snapshot);
  const text = `${levelText(evaluation, row)}\n`;
  return snapshot === null ? text : `${snapshot}\n\n${text}`;
}

/**
 * `aletha level`: judges the row of `--until` that `aletha metrics summary` computes for the same
 * options, and the repository signals of the tree of the commit `--ref` names, against the level
 * table and prints every level's criteria with status and measured value, the reached level, the
 * demotion rule and what each signal does not show, as text or as the JSON of `levelJson`; with
 * `--github` the snapshot's line comes first and the checks it says the default branch requires
 * decide `gate-workflows`. `--min-sample` above the table's `minSample` raises the smallest sample a rate is judged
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
    const row = summary.rows[0];
    if (row === undefined) throw new Error("level: the summary of one day has no row");
    const evaluation = judge(summary, row, cwd);
    process.stdout.write(render(evaluation, row, summary.snapshot?.line ?? null, options.format));
    return 0;
  } catch (error) {
    if (!(error instanceof MetricsFailure)) throw error;
    for (const line of error.lines) console.error(line);
    return 1;
  }
}
