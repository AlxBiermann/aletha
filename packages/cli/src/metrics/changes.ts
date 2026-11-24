import {
  EVIDENCE_ROOTS,
  changeRows,
  changesCi,
  changesCsv,
  changesLeadTime,
  changesText,
} from "@trellis/core";
import type { ChangeRow } from "@trellis/core";
import { MetricsFailure, readBundleAt, readFirstParentLog, resolveRef } from "./git.ts";
import { readSnapshot } from "./snapshot.ts";

const COMMAND = "metrics changes";

/** The output formats of `metrics changes`. */
export const CHANGES_FORMATS = ["text", "csv"] as const;

export interface ChangesOptions {
  readonly ref: string;
  readonly github?: string;
  readonly format: (typeof CHANGES_FORMATS)[number];
}

/**
 * The rows of the first-parent history of `ref` in the repository at `cwd`, oldest first, and the
 * full SHA `ref` named; bundles count under each evidence root of `roots`. Throws a
 * `MetricsFailure` outside a git repository, in a shallow or partial clone, for an unknown ref and
 * for a log it cannot read. Reads git only, offline; runs nothing from the repository.
 */
export function readChanges(
  ref: string,
  cwd: string,
  roots: readonly string[] = EVIDENCE_ROOTS,
): { sha: string; rows: ChangeRow[] } {
  const sha = resolveRef(COMMAND, ref, cwd);
  const commits = readFirstParentLog(sha, cwd);
  const rows = changeRows(commits, (commit, dir) => readBundleAt(commit, dir, cwd), roots);
  return { sha, rows };
}

/** The output of `metrics changes`; `--github` is read and checked before git. */
function render(options: ChangesOptions, cwd: string): string {
  const snapshot = options.github === undefined ? null : readSnapshot(COMMAND, options.github, cwd);
  const { rows } = readChanges(options.ref, cwd);
  const github =
    snapshot === null
      ? null
      : {
          ci: changesCi(snapshot.ci, rows),
          leadTimes: changesLeadTime(snapshot.ci.pulls, rows),
          jobData: snapshot.ci.jobData,
        };
  if (options.format === "csv") return changesCsv(rows, github);
  const text = changesText(rows, github);
  return snapshot === null ? text : `${snapshot.line}\n${text}`;
}

/** `trellis metrics changes`: prints the rows; a refusal goes to stderr. Returns the exit code. */
export function runChanges(options: ChangesOptions, cwd = process.cwd()): number {
  try {
    process.stdout.write(render(options, cwd));
    return 0;
  } catch (error) {
    if (!(error instanceof MetricsFailure)) throw error;
    for (const line of error.lines) console.error(line);
    return 1;
  }
}
