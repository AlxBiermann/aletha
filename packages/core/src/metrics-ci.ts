import type { GithubSnapshot, SnapshotPull, SnapshotRun } from "./github-snapshot.ts";
import type { ChangeCi, ChangeRow, ChangesCi } from "./metrics.ts";

// K-2 metrics from a GitHub snapshot (`trellis metrics fetch`): the CI attempts, which of them are
// flaky, and which runs belong to a merged change. Pure; the definitions are in
// `docs/architecture.md`, "Metrics". The snapshot is read only through `parseGithubSnapshot`.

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
export function ciCounts(attempts: readonly CiAttempt[], first: string, last: string): ChangeCi {
  const inWindow = attempts.filter(({ day }) => first <= day && day <= last);
  return { runs: inWindow.length, flaky: inWindow.filter(({ flaky }) => flaky).length };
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
 * The CI counts of each change of `rows` that has a snapshot PR created on or after the snapshot's
 * `since`, by commit; a change without one is not in the map (not measured).
 */
export function changesCi(ci: CiData, rows: readonly ChangeRow[]): ChangesCi {
  const counts = new Map<string, ChangeCi>();
  for (const row of rows) {
    const pull = pullOfChange(ci.pulls, row);
    if (pull === null || !pullCovered(ci.since, pull)) continue;
    const ids = new Set(pullRuns(ci.runs, pull).map(({ id }) => id));
    const mine = ci.attempts.filter(({ runId }) => ids.has(runId));
    counts.set(row.commit, { runs: mine.length, flaky: mine.filter(({ flaky }) => flaky).length });
  }
  return counts;
}
