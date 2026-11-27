import type { GithubSnapshot, SnapshotJob, SnapshotPull, SnapshotRun } from "./github-snapshot.ts";
import { NO_JOB_DATA } from "./metrics.ts";
import type { ChangeCi, ChangeRow, ChangesCi } from "./metrics.ts";

// K-2 metrics from a GitHub snapshot (`aletha metrics fetch`): the CI attempts, which of them are
// flaky, which runs belong to a merged change, and the runner minutes of their jobs. Pure; the
// definitions are in `docs/architecture/metrics-flake-rate.md` and
// `docs/architecture/metrics-ci-minutes.md`. The snapshot is read only through
// `parseGithubSnapshot`.

/**
 * The events whose runs count. `pull_request_target` is left out: it runs the base branch's
 * workflow (in this repo `protected-paths`, red by design whenever a PR touches a protected path),
 * so its red attempts say nothing about the change; `schedule`, `workflow_dispatch` and the like
 * belong to no change.
 */
export const CI_EVENTS: readonly string[] = ["push", "pull_request", "merge_group"];

/** A counted attempt: conclusion `success` or `failure` of a run whose event is in `CI_EVENTS`. */
export interface CiAttempt {
  readonly runId: number;
  readonly attempt: number;
  readonly headBranch: string | null;
  /** The run's `createdAt`. */
  readonly runCreatedAt: string;
  /** UTC day (`YYYY-MM-DD`) of the attempt's `startedAt`, the run's `createdAt` when null. */
  readonly day: string;
  readonly conclusion: "success" | "failure";
  /** A `success` right after a `failure` of the same workflow, event and commit. */
  readonly flaky: boolean;
}

/** What the CI columns are computed from. */
export interface CiData {
  /** The snapshot's first day, `since`. */
  readonly since: string;
  /** The snapshot's last day: the UTC day of its `fetchedAt`. */
  readonly until: string;
  readonly pulls: readonly SnapshotPull[];
  readonly runs: readonly SnapshotRun[];
  /** Every counted attempt, by run id, then attempt number. */
  readonly attempts: readonly CiAttempt[];
  /** Some run has jobs, or there is no run: false for a snapshot written before jobs were fetched. */
  readonly jobData: boolean;
}

const isCounted = (conclusion: string | null): conclusion is "success" | "failure" =>
  conclusion === "success" || conclusion === "failure";

/** The counted attempts of `run`, not yet judged flaky. */
function countedAttempts(run: SnapshotRun): Omit<CiAttempt, "flaky">[] {
  return run.attempts.flatMap(({ attempt, conclusion, startedAt }) =>
    isCounted(conclusion)
      ? [
          {
            runId: run.id,
            attempt,
            headBranch: run.headBranch,
            runCreatedAt: run.createdAt,
            day: (startedAt ?? run.createdAt).slice(0, 10),
            conclusion,
          },
        ]
      : [],
  );
}

/**
 * The counted attempts of runs of one workflow, event and commit, in the order they ran (run
 * `createdAt`, run id, attempt number): a `success` right after a `failure` is flaky.
 */
function judgeGroup(runs: readonly SnapshotRun[]): CiAttempt[] {
  const ordered = [...runs]
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id - b.id)
    .flatMap(countedAttempts);
  return ordered.map((attempt, i) => ({
    ...attempt,
    flaky: attempt.conclusion === "success" && ordered[i - 1]?.conclusion === "failure",
  }));
}

/** Every counted attempt of `runs`, each judged flaky or not, by run id, then attempt number. */
export function ciAttempts(runs: readonly SnapshotRun[]): CiAttempt[] {
  const groups = new Map<string, SnapshotRun[]>();
  for (const run of runs.filter(({ event }) => CI_EVENTS.includes(event))) {
    const key = JSON.stringify([run.workflow, run.event, run.headSha]);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [run]);
    else group.push(run);
  }
  return [...groups.values()]
    .flatMap(judgeGroup)
    .sort((a, b) => a.runId - b.runId || a.attempt - b.attempt);
}

/** The CI data of a parsed snapshot. */
export function ciData(snapshot: GithubSnapshot): CiData {
  return {
    since: snapshot.since,
    until: snapshot.fetchedAt.slice(0, 10),
    pulls: snapshot.pulls,
    runs: snapshot.runs,
    attempts: ciAttempts(snapshot.runs),
    jobData:
      snapshot.runs.length === 0 ||
      snapshot.runs.some(({ attempts }) => attempts[0]?.jobs !== undefined),
  };
}

/**
 * Why the UTC days `first` to `last` cannot be measured from `ci`: the snapshot starts after
 * `first` or ends before `last`. Null when it covers them.
 */
export function ciGap(ci: Pick<CiData, "since" | "until">, first: string, last: string) {
  if (first < ci.since) return `the snapshot starts ${ci.since}`;
  if (last > ci.until) return `the snapshot ends ${ci.until}`;
  return null;
}

/** The counted and flaky attempts of `attempts` whose day lies from `first` to `last`. */
export function ciCounts(attempts: readonly CiAttempt[], first: string, last: string) {
  const inWindow = attempts.filter(({ day }) => first <= day && day <= last);
  return { runs: inWindow.length, flaky: inWindow.filter(({ flaky }) => flaky).length };
}

/** Whole seconds since the epoch of an ISO 8601 instant; a fraction of a second is dropped. */
const epochSeconds = (instant: string) => Math.floor(Date.parse(instant) / 1000);

/** The runner seconds of `jobs`: each `completedAt − startedAt` in whole seconds, at least 0, summed. */
function jobSeconds(jobs: readonly SnapshotJob[]): number {
  return jobs.reduce(
    (sum, job) => sum + Math.max(0, epochSeconds(job.completedAt) - epochSeconds(job.startedAt)),
    0,
  );
}

/**
 * The runner seconds of `run`: the jobs of every attempt (`jobSeconds`); null when it lacks job
 * data.
 */
export function runSeconds(run: SnapshotRun): number | null {
  if (run.attempts.some(({ jobs }) => jobs === undefined)) return null;
  return jobSeconds(run.attempts.flatMap(({ jobs }) => jobs ?? []));
}

/**
 * `seconds` divided by `per` (1 or more) in minutes, rounded half up to one decimal, computed in
 * whole numbers so no binary fraction can tip it: ⌊(2·seconds + 6·per) / (12·per)⌋ / 10.
 */
export function ciMinutes(seconds: number, per = 1): number {
  return Math.floor((2 * seconds + 6 * per) / (12 * per)) / 10;
}

/** Whether `day` (`YYYY-MM-DD`) lies from `first` to `last`. */
const within = (day: string, first: string, last: string) => first <= day && day <= last;

/**
 * Why the CI minutes of the UTC days `first` to `last` cannot be measured from `ci`: the snapshot
 * does not cover them (`ciGap`), holds no job data at all, or has a run without job data
 * (unfinished, or not fetched before a rate limit) with an attempt that started on one of the
 * days or the day before `first` (the day of its `startedAt`, the run's `createdAt` when null):
 * jobs start after their attempt, so a run started late the day before can have jobs in the
 * window. Null when they can.
 */
export function ciMinutesGap(
  ci: Pick<CiData, "since" | "until" | "runs" | "jobData">,
  first: string,
  last: string,
): string | null {
  const gap = ciGap(ci, first, last);
  if (gap !== null) return gap;
  if (!ci.jobData) return NO_JOB_DATA;
  const before = new Date(Date.parse(`${first}T00:00:00Z`) - 86_400_000).toISOString();
  const missing = ci.runs.filter(
    (run) =>
      runSeconds(run) === null &&
      run.attempts.some(({ startedAt }) =>
        within((startedAt ?? run.createdAt).slice(0, 10), before.slice(0, 10), last),
      ),
  ).length;
  if (missing === 0) return null;
  const runs = missing === 1 ? "1 run" : `${String(missing)} runs`;
  return `${runs} without job data started in the window or the day before`;
}

/**
 * The runner seconds of the jobs of `runs` that started on the UTC days `first` to `last`,
 * whatever their run's branch, event or workflow.
 */
export function windowSeconds(runs: readonly SnapshotRun[], first: string, last: string): number {
  const jobs = runs.flatMap(({ attempts }) => attempts.flatMap(({ jobs: own }) => own ?? []));
  return jobSeconds(jobs.filter(({ startedAt }) => within(startedAt.slice(0, 10), first, last)));
}

/**
 * The snapshot PR of a change: the one whose `mergeCommit` is its commit, else the one whose
 * number is its `pr`; null when none is.
 */
export function pullOfChange(pulls: readonly SnapshotPull[], row: ChangeRow): SnapshotPull | null {
  return (
    pulls.find(({ mergeCommit }) => mergeCommit === row.commit) ??
    pulls.find(({ number }) => number === row.pr) ??
    null
  );
}

/**
 * The runs of a merged PR: those on its head branch created from its `createdAt` to its
 * `mergedAt`, both included. GitHub empties a run's `pull_requests` once the branch is deleted,
 * so branch and time are the link; the window keeps out runs of an earlier PR from the same
 * branch. Push runs on the base branch after the merge (`headSha` = `mergeCommit`) are not among
 * them.
 */
export function pullRuns(runs: readonly SnapshotRun[], pull: SnapshotPull): SnapshotRun[] {
  const from = Date.parse(pull.createdAt);
  const to = Date.parse(pull.mergedAt);
  return runs.filter(({ headBranch, createdAt }) => {
    const at = Date.parse(createdAt);
    return headBranch === pull.headRefName && from <= at && at <= to;
  });
}

/** Whether all runs of `pull` can be in a snapshot that starts `since`: it was created then or later. */
export function pullCovered(since: string, pull: SnapshotPull): boolean {
  return Date.parse(pull.createdAt) >= Date.parse(`${since}T00:00:00Z`);
}

/**
 * The runner minutes of `runs`, the runs of one PR: their seconds summed (`runSeconds`), in
 * minutes; null when the snapshot holds no job data or one of them lacks it, never a part.
 */
function pullMinutes(ci: CiData, runs: readonly SnapshotRun[]): number | null {
  const seconds = runs.map(runSeconds);
  if (!ci.jobData || seconds.includes(null)) return null;
  return ciMinutes(seconds.reduce<number>((sum, s) => sum + (s ?? 0), 0));
}

/**
 * The CI of each change of `rows` that has a snapshot PR created on or after the snapshot's
 * `since`, by commit: the counted and flaky attempts of its runs (`pullRuns`), and the runner
 * minutes of all their jobs, every event and workflow included; a change without such a PR is not
 * in the map (not measured).
 */
export function changesCi(ci: CiData, rows: readonly ChangeRow[]): ChangesCi {
  const counts = new Map<string, ChangeCi>();
  for (const row of rows) {
    const pull = pullOfChange(ci.pulls, row);
    if (pull === null || !pullCovered(ci.since, pull)) continue;
    const runs = pullRuns(ci.runs, pull);
    const ids = new Set(runs.map(({ id }) => id));
    const mine = ci.attempts.filter(({ runId }) => ids.has(runId));
    counts.set(row.commit, {
      runs: mine.length,
      flaky: mine.filter(({ flaky }) => flaky).length,
      minutes: pullMinutes(ci, runs),
    });
  }
  return counts;
}
