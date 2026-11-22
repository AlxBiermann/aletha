import { changeRows, changesCsv, changesText } from "@trellis/core";
import type { ChangeRow } from "@trellis/core";
import { MetricsFailure, readBundleAt, readFirstParentLog, resolveRef } from "./git.ts";

const COMMAND = "metrics changes";

/** The output formats of `metrics changes`. */
export const CHANGES_FORMATS = ["text", "csv"] as const;

export interface ChangesOptions {
  readonly ref: string;
  readonly format: (typeof CHANGES_FORMATS)[number];
}

/**
 * The rows of the first-parent history of `ref` in the repository at `cwd`, oldest first, and the
 * full SHA `ref` named. Throws a `MetricsFailure` outside a git repository, in a shallow or
 * partial clone, for an unknown ref and for a log it cannot read. Reads git only, offline; runs
 * nothing from the repository.
 */
export function readChanges(ref: string, cwd: string): { sha: string; rows: ChangeRow[] } {
  const sha = resolveRef(COMMAND, ref, cwd);
  const commits = readFirstParentLog(sha, cwd);
  return { sha, rows: changeRows(commits, (commit, issue) => readBundleAt(commit, issue, cwd)) };
}

/** `trellis metrics changes`: prints the rows; a refusal goes to stderr. Returns the exit code. */
export function runChanges(options: ChangesOptions, cwd = process.cwd()): number {
  try {
    const { rows } = readChanges(options.ref, cwd);
    process.stdout.write(options.format === "csv" ? changesCsv(rows) : changesText(rows));
    return 0;
  } catch (error) {
    if (!(error instanceof MetricsFailure)) throw error;
    for (const line of error.lines) console.error(line);
    return 1;
  }
}
