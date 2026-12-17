import {
  MetricsError,
  RatchetInputError,
  addDays,
  baselineViolations,
  changeRows,
  parseBaseline,
  summaryCsv,
  summaryJson,
  summaryRows,
  summarySchema,
  summarySpec,
  summaryText,
} from "@aletha/core";
import type {
  BaselinePoint,
  LoggedCommit,
  SummaryInput,
  SummaryRow,
  SummarySpec,
} from "@aletha/core";
import {
  MetricsFailure,
  readBundleAt,
  readFirstParentLog,
  readTreeFiles,
  readTreeTexts,
  resolveRef,
} from "./git.ts";
import { readSnapshot } from "./snapshot.ts";
import type { LoadedSnapshot } from "./snapshot.ts";

const COMMAND = "metrics summary";
const BASELINE = ".aletha/baseline.json";
const BASELINE_BOUNDS = { fileBytes: 16 * 1024 * 1024, totalBytes: 16 * 1024 * 1024, files: 1 };

function readBaseline(sha: string, cwd: string): number | null {
  const file = readTreeFiles(sha, cwd).find(({ path }) => path === BASELINE);
  if (!file) return null;
  const text = readTreeTexts([file], [BASELINE], cwd, BASELINE_BOUNDS)[BASELINE];
  if (text === undefined) return null;
  try {
    return baselineViolations(parseBaseline(JSON.parse(text)).counts);
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof RatchetInputError) return null;
    throw error;
  }
}

/**
 * Walk back to the version in force on the first day. Only read a changed blob if some
 * requested day ends on that version. A child can predate its parent: the earliest committer
 * date sharing the version determines the first day it can appear on.
 */
function readBaselines(commits: readonly LoggedCommit[], spec: SummarySpec, cwd: string) {
  const points: BaselinePoint[] = [];
  const first = addDays(spec.until, 1 - spec.days);
  let until = spec.until;
  let earliest: string | undefined;
  for (let i = commits.length - 1; i >= 0; i--) {
    const commit = commits[i];
    if (!commit) continue;
    if (earliest === undefined || commit.committedAt < earliest) earliest = commit.committedAt;
    const day = earliest.slice(0, 10);
    if (day > until) continue;
    const removed = commit.removedPaths.includes(BASELINE);
    if (!removed && !commit.changedPaths.includes(BASELINE)) continue;
    points.push({
      committedAt: earliest,
      violations: removed ? null : readBaseline(commit.sha, cwd),
    });
    if (day <= first) break;
    until = addDays(day, -1);
    earliest = undefined;
  }
  return points.reverse();
}

/** The output formats of `metrics summary`. */
export const SUMMARY_FORMATS = ["text", "csv", "json"] as const;

export interface SummaryOptions {
  readonly ref: string;
  readonly until?: string;
  readonly window: string;
  readonly days: string;
  readonly minSample: string;
  readonly github?: string;
  readonly format: (typeof SUMMARY_FORMATS)[number];
  /** The JSON schema to write, as typed; `--format json` only. */
  readonly schema?: string;
}

/**
 * What `readSummary` returns: the full SHA of the ref, the checked spec, the daily rows, and the
 * `--github` snapshot they were computed with (null without one).
 */
export interface Summary {
  readonly sha: string;
  readonly spec: SummarySpec;
  readonly rows: SummaryRow[];
  readonly snapshot: LoadedSnapshot | null;
}

/**
 * The daily summary of the first-parent history of `ref` in the repository at `cwd`: the reader
 * `aletha metrics summary` prints and `aletha level` reads. Checks `input`, then the GitHub
 * snapshot `github` (a path from `cwd`; it fills the flake-rate and lead-time columns), before
 * reading git, then refuses like `metrics changes` (outside a repository, shallow or partial clone,
 * unknown ref); every refusal is a `MetricsFailure` whose lines name the option or the fix.
 * Offline; runs nothing from the repository.
 */
export function readSummary(
  ref: string,
  input: SummaryInput,
  cwd: string,
  github: string | null = null,
): Summary {
  let spec: SummarySpec;
  try {
    spec = summarySpec(input);
  } catch (error) {
    if (!(error instanceof MetricsError)) throw error;
    throw new MetricsFailure([`${COMMAND}: ${error.message}`]);
  }
  const snapshot = github === null ? null : readSnapshot(COMMAND, github, cwd);
  const sha = resolveRef(COMMAND, ref, cwd);
  const commits = readFirstParentLog(sha, cwd);
  const changes = changeRows(commits, (commit, dir) => readBundleAt(commit, dir, cwd));
  const rows = summaryRows(changes, spec, snapshot?.ci ?? null, readBaselines(commits, spec, cwd));
  return { sha, spec, rows, snapshot };
}

/**
 * The JSON schema `--schema` pins (undefined without it), checked before git is read; a
 * `MetricsFailure` for a schema not in `SUMMARY_SCHEMAS` or a format other than JSON.
 */
function pinnedSchema({ schema, format }: SummaryOptions): number | undefined {
  if (schema === undefined) return undefined;
  if (format !== "json") {
    throw new MetricsFailure([`${COMMAND}: --schema applies to --format json only`]);
  }
  try {
    return summarySchema(schema);
  } catch (error) {
    if (!(error instanceof MetricsError)) throw error;
    throw new MetricsFailure([`${COMMAND}: ${error.message}`]);
  }
}

/** The output of `summary` in `format`, JSON in `schema`; text starts with the snapshot's line. */
function render(
  { sha, spec, rows, snapshot }: Summary,
  format: SummaryOptions["format"],
  schema: number | undefined,
): string {
  if (format === "csv") return summaryCsv(rows);
  if (format === "json") return summaryJson(sha, spec, rows, schema);
  const text = summaryText(rows, spec, snapshot?.ci ?? null);
  return snapshot === null ? text : `${snapshot.line}\n\n${text}`;
}

/** `aletha metrics summary`: prints the rows; a refusal goes to stderr. Returns the exit code. */
export function runSummary(options: SummaryOptions, cwd = process.cwd()): number {
  const input = {
    // The default `--until`: today in UTC.
    until: options.until ?? new Date().toISOString().slice(0, 10),
    window: options.window,
    days: options.days,
    minSample: options.minSample,
  };
  try {
    const schema = pinnedSchema(options);
    const summary = readSummary(options.ref, input, cwd, options.github ?? null);
    process.stdout.write(render(summary, options.format, schema));
    return 0;
  } catch (error) {
    if (!(error instanceof MetricsFailure)) throw error;
    for (const line of error.lines) console.error(line);
    return 1;
  }
}
