// The jobs side of `aletha metrics fetch`: the earlier snapshot whose finished runs are reused, and
// one jobs listing per run, which stops at a rate limit and keeps what it has, and skips a run
// whose listing GitHub did not give (a 5xx or no answer after the client's retries).
import { readFileSync } from "node:fs";
import { GithubSnapshotError, parseGithubSnapshot, parseJobsPage, withJobs } from "@aletha/core";
import type { CollectedRun, GithubSnapshot, ListedJob, SnapshotRun } from "@aletha/core";
import { RateLimited, TransientFailure } from "../github/index.ts";
import type { GithubApi, Reply } from "../github/index.ts";

/** The runs of the snapshot `--out` held before this fetch, and why none when it held some file. */
export interface PreviousRuns {
  readonly runs: ReadonlyMap<number, SnapshotRun>;
  /** Why the file at `--out` gives nothing to reuse; null when it does or there is none. */
  readonly note: string | null;
  /** The first day and the fetch time of that snapshot; null without a usable one. */
  readonly covers: { readonly since: string; readonly fetchedAt: string } | null;
}

/** From this age on a kept snapshot gives way to a shorter one, so repeated stops still move on. */
const KEEP_MS = 2 * 86_400_000;

/** Whether `keep` reaches further back than `from` and was fetched less than `KEEP_MS` before. */
export function outlasts(keep: PreviousRuns["covers"], from: string, fetchedAt: string): boolean {
  if (keep === null || keep.since >= from) return false;
  return Date.parse(fetchedAt) - Date.parse(keep.fetchedAt) < KEEP_MS;
}

const UNREADABLE = "is not a readable JSON file";

/** A missing cache is silent. Other file errors explain why no runs could be reused. */
function readFailure(error: unknown): string | null {
  if (!(error instanceof Error && "code" in error)) throw error;
  if (error.code === "ENOENT") return null;
  if (
    "syscall" in error ||
    error.code === "ERR_ACCESS_DENIED" ||
    error.code === "ERR_FS_FILE_TOO_LARGE" ||
    error.code === "ERR_STRING_TOO_LONG" ||
    error.code === "ERR_FS_EISDIR"
  ) {
    return UNREADABLE;
  }
  throw error;
}

/**
 * The runs of the snapshot in `path` by id when it is a valid snapshot of `repo` (names compared
 * case-insensitively, as GitHub does). Anything else gives none: no file; a file that cannot be
 * read, is not JSON or breaks the schema, or one of another repository (each with a note; the
 * fetch replaces it as before).
 */
export function previousRuns(path: string, repo: string): PreviousRuns {
  const none = (note: string | null): PreviousRuns => ({ runs: new Map(), note, covers: null });
  if (path.includes("\0")) return none(UNREADABLE);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    return none(readFailure(error));
  }
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return none(UNREADABLE);
    throw error;
  }
  if (input === null) return none(null);
  let snapshot: GithubSnapshot;
  try {
    snapshot = parseGithubSnapshot(input);
  } catch (error) {
    if (!(error instanceof GithubSnapshotError)) throw error;
    return none("is not a valid snapshot");
  }
  if (snapshot.repo.toLowerCase() !== repo.toLowerCase()) return none(`is of ${snapshot.repo}`);
  const { since, fetchedAt } = snapshot;
  const runs = new Map(snapshot.runs.map((run) => [run.id, run]));
  return { runs, note: null, covers: { since, fetchedAt } };
}

/** Every job of run `id`: `GET <runs>/<id>/jobs?filter=all&per_page=100`, all pages. */
async function listJobs(api: GithubApi, runs: string, id: number): Promise<ListedJob[]> {
  const jobs: ListedJob[] = [];
  const first = api.url(`${runs}/${String(id)}/jobs`, { filter: "all", per_page: "100" });
  for (let next: URL | null = first; next !== null;) {
    const page: Reply<ListedJob[]> = await api.get(next, parseJobsPage);
    jobs.push(...page.value);
    next = page.next;
  }
  return jobs;
}

/**
 * What the jobs calls leave: every run, with jobs where they were fetched, the limit hit, and the
 * failure of each run skipped.
 */
export interface JobsResult {
  readonly runs: CollectedRun[];
  readonly limit: RateLimited | null;
  readonly skipped: readonly TransientFailure[];
}

/** Lists the jobs of `run` into `byId`; returns a `TransientFailure` or `RateLimited`, else null. */
async function tryJobs(
  api: GithubApi,
  runs: string,
  run: CollectedRun,
  byId: Map<number, CollectedRun>,
): Promise<TransientFailure | RateLimited | null> {
  try {
    byId.set(run.id, withJobs(run, await listJobs(api, runs, run.id)));
    return null;
  } catch (error) {
    if (error instanceof TransientFailure || error instanceof RateLimited) return error;
    throw error;
  }
}

/**
 * The jobs of each run of `runs` that has finished (every attempt has a conclusion) and has none
 * yet (not reused), newest run first, one listing per run under the runs path `runs` (`withJobs`
 * decides whether it is final). A `TransientFailure` skips that run, which keeps no jobs; one on a
 * call that started with the client's retries already spent also ends the calls, so a GitHub that
 * keeps failing costs a bounded time. A rate limit stops the calls: the runs not reached keep no
 * jobs and the limit is returned; any other error is thrown.
 */
export async function fetchJobs(
  api: GithubApi,
  runs: string,
  collected: readonly CollectedRun[],
): Promise<JobsResult> {
  const byId = new Map(collected.map((run) => [run.id, run]));
  const todo = collected
    .filter(({ attempts }) => attempts.every((a) => a.jobs === undefined && a.conclusion !== null))
    .sort((a, b) => b.id - a.id);
  const skipped: TransientFailure[] = [];
  for (const run of todo) {
    const couldRetry = api.canRetry;
    const failure = await tryJobs(api, runs, run, byId);
    if (failure instanceof RateLimited)
      return { runs: [...byId.values()], limit: failure, skipped };
    if (failure === null) continue;
    skipped.push(failure);
    if (!couldRetry) break;
  }
  return { runs: [...byId.values()], limit: null, skipped };
}
