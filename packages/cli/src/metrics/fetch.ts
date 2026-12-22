import {
  GithubSnapshotError,
  GITHUB_SNAPSHOT_PATH,
  PULLS_QUERY,
  buildGithubSnapshot,
  daysBack,
  graphqlUrl,
  parseAttempt,
  parseBranchProtection,
  parseBranchRules,
  parseDefaultBranch,
  parsePullsPage,
  parseRunsPage,
  pullsEndBefore,
  reusableRun,
  serializeGithubSnapshot,
} from "@aletha/core";
import type {
  CollectedRun,
  GithubSnapshot,
  ListedRun,
  PullsPage,
  RequiredCheck,
  RequiredChecks,
  SnapshotPull,
  SnapshotRun,
} from "@aletha/core";
import { MetricsFailure } from "./git.ts";
import {
  CallBudgetSpent,
  GithubApi,
  GithubFailure,
  RateLimited,
  TransientFailure,
  pause,
  planSnapshotFetch,
  writeSnapshotFile,
} from "../github/index.ts";
import type { FetchFn, GithubCaller, Reply, SnapshotFetchPlan } from "../github/index.ts";
import { fetchJobs, outlasts, previousRuns } from "./jobs.ts";
import type { PreviousRuns } from "./jobs.ts";

/** GitHub lists at most this many results of one `created` query. */
const RESULT_CAP = 1000;

/** The client's settings for this command: what its messages start with, the access it needs. */
const CALLER: GithubCaller = {
  command: "metrics fetch",
  userAgent: "aletha-metrics-fetch",
  access:
    "the token needs read access to Pull requests, Actions and Contents (in a workflow: `permissions: { contents: read, pull-requests: read, actions: read }`)",
};

export interface FetchOptions {
  readonly repo?: string;
  readonly since: string;
  readonly out?: string;
  readonly apiUrl: string;
  /** `--max-calls <n>`: at most this many requests; the next one stops the fetch unsent. */
  readonly maxCalls?: string;
  /**
   * `--allow-rate-limit`: a stop at GitHub's rate limit is a warning and exit 0, and a stop leaves a
   * longer snapshot at `--out` in place for up to two days.
   */
  readonly allowRateLimit?: boolean;
}

/**
 * What `runFetch` reads besides the options; tests pass a stub `fetch`, a fixed clock and a `wait`
 * that returns at once.
 */
export interface FetchContext {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly fetch: FetchFn;
  readonly now: () => Date;
  /** Waits `ms` before the client retries a call that got a 5xx or no answer. */
  readonly wait: (ms: number) => Promise<void>;
  readonly log: (line: string) => void;
  readonly error: (line: string) => void;
}

/** A checked `metrics fetch` call: everything it needs before the first request. */
type Plan = SnapshotFetchPlan;

/**
 * The runs collected so far, the oldest day from which on they are complete (null: none), the
 * runs of the snapshot `--out` held before by id, how many of them were reused, and the required
 * checks once they were read.
 */
interface Progress {
  requiredChecks?: RequiredChecks;
  pulls: SnapshotPull[] | null;
  runs: CollectedRun[];
  completeFrom: string | null;
  readonly previous: ReadonlyMap<number, SnapshotRun>;
  /** What the snapshot at `--out` covers when a stop must not shorten it; else null. */
  readonly keep: PreviousRuns["covers"];
  reused: number;
}

const prefixed = (lines: readonly string[]) => lines.map((line) => `metrics fetch: ${line}`);

function refuse(...lines: string[]): never {
  throw new MetricsFailure(prefixed(lines));
}

/** GitHub's rate limit stopped the fetch before its runs were complete; never `--max-calls`. */
class RateLimitStop extends MetricsFailure {}

/** Whether GitHub stopped the calls, and not the caller's own `--max-calls`. */
const isGithubLimit = (limit: RateLimited) => !(limit instanceof CallBudgetSpent);

/** `--max-calls` as a whole number from 1 on; null when it is not given. */
function callBudget(value: string | undefined): number | null {
  if (value === undefined) return null;
  const number = /^\d+$/.test(value) ? Number(value) : Number.NaN;
  if (Number.isSafeInteger(number) && number >= 1) return number;
  return refuse(`--max-calls must be a whole number from 1 on, got ${JSON.stringify(value)}`);
}

/** The merged PRs, page by page, until a page ends before `since`. */
async function fetchPulls(api: GithubApi, plan: Plan): Promise<SnapshotPull[]> {
  const url = new URL(graphqlUrl(plan.base));
  const pulls: SnapshotPull[] = [];
  let cursor: string | null = null;
  for (;;) {
    const variables = { owner: plan.owner, name: plan.name, cursor };
    const page: PullsPage = await api.graphql(
      url,
      { query: PULLS_QUERY, variables },
      parsePullsPage,
    );
    pulls.push(...page.pulls);
    if (page.next === null || pullsEndBefore(page, plan.since)) return pulls;
    cursor = page.next;
  }
}

/** Every run of the listing whose first page is `first`, each id once (pages shift while read). */
async function listAll(api: GithubApi, first: Reply<{ runs: ListedRun[] }>): Promise<ListedRun[]> {
  const runs = new Map(first.value.runs.map((run) => [run.id, run]));
  for (let next = first.next; next !== null;) {
    const page = await api.get(next, parseRunsPage);
    for (const run of page.value.runs) runs.set(run.id, run);
    next = page.next;
  }
  return [...runs.values()];
}

/**
 * `runs` with their earlier attempts, one call per earlier attempt; a run `reusableRun` finds in
 * `progress.previous` is taken from there with its attempts and jobs, without a call.
 */
async function withAttempts(
  api: GithubApi,
  plan: Plan,
  progress: Progress,
  runs: readonly ListedRun[],
) {
  const collected: CollectedRun[] = [];
  for (const listed of runs) {
    const reused = reusableRun(progress.previous.get(listed.id), listed);
    if (reused !== null) {
      progress.reused += 1;
      collected.push(reused);
      continue;
    }
    const { latest, ...run } = listed;
    const attempts = [];
    for (let k = 1; k < latest.attempt; k += 1) {
      const path = `/repos/${plan.owner}/${plan.name}/actions/runs/${String(run.id)}/attempts/${String(k)}`;
      attempts.push((await api.get(api.url(path), parseAttempt)).value);
    }
    collected.push({ ...run, attempts: [...attempts, latest] });
  }
  return collected;
}

/**
 * The runs created from `since` on, with all attempts, into `progress`: one listing when GitHub
 * has at most 1000, else one per UTC day, newest first, so a rate limit leaves whole days.
 */
async function fetchRuns(api: GithubApi, plan: Plan, progress: Progress): Promise<void> {
  const path = `/repos/${plan.owner}/${plan.name}/actions/runs`;
  const listing = (created: string) => api.url(path, { created, per_page: "100" });
  const first = await api.get(listing(`>=${plan.since}T00:00:00Z`), parseRunsPage);
  if (first.value.totalCount <= RESULT_CAP) {
    progress.runs.push(...(await withAttempts(api, plan, progress, await listAll(api, first))));
    progress.completeFrom = plan.since;
    return;
  }
  for (const day of daysBack(plan.since, plan.fetchedAt.slice(0, 10))) {
    const page = await api.get(listing(`${day}T00:00:00Z..${day}T23:59:59Z`), parseRunsPage);
    const count = page.value.totalCount;
    if (count > RESULT_CAP) {
      refuse(
        `${day} has ${String(count)} workflow runs; GitHub lists at most ${String(RESULT_CAP)} per query, so that day cannot be fetched completely`,
      );
    }
    progress.runs.push(...(await withAttempts(api, plan, progress, await listAll(api, page))));
    progress.completeFrom = day;
  }
}

/** What `read` returns; null when GitHub answered 403 or 404: it does not let the token see that. */
async function readable<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof GithubFailure && (error.status === 403 || error.status === 404)) {
      return null;
    }
    throw error;
  }
}

/** The checks the rulesets that apply to the branch at `path` require, all pages. */
async function rulesetChecks(api: GithubApi, path: string): Promise<RequiredCheck[]> {
  const checks: RequiredCheck[] = [];
  for (let next: URL | null = api.url(path, { per_page: "100" }); next !== null;) {
    const page: Reply<RequiredCheck[]> = await api.get(next, parseBranchRules);
    checks.push(...page.value);
    next = page.next;
  }
  return checks;
}

/**
 * The status checks the default branch requires: one call for its name, then its rulesets and its
 * classic protection. A 403 or 404 leaves that source unread instead of failing the fetch.
 */
async function fetchRequiredChecks(api: GithubApi, plan: Plan): Promise<RequiredChecks> {
  const repo = `/repos/${plan.owner}/${plan.name}`;
  const branch = await readable(
    async () => (await api.get(api.url(repo), parseDefaultBranch)).value,
  );
  if (branch === null) return { branch, checks: [], unread: ["ruleset", "branch protection"] };
  const name = encodeURIComponent(branch);
  const rules = await readable(() => rulesetChecks(api, `${repo}/rules/branches/${name}`));
  const classic = await readable(
    async () => (await api.get(api.url(`${repo}/branches/${name}`), parseBranchProtection)).value,
  );
  return {
    branch,
    checks: [...(rules ?? []), ...(classic ?? [])],
    unread: [
      ...(rules === null ? (["ruleset"] as const) : []),
      ...(classic === null ? (["branch protection"] as const) : []),
    ],
  };
}

/**
 * Reads the required checks into `progress`; returns the rate limit or budget that stopped it. A
 * 5xx or no answer after the client's retries leaves them unread: the runs are worth keeping.
 */
async function readRequiredChecks(
  api: GithubApi,
  plan: Plan,
  progress: Progress,
): Promise<RateLimited | null> {
  try {
    progress.requiredChecks = await fetchRequiredChecks(api, plan);
    return null;
  } catch (error) {
    if (error instanceof RateLimited) return error;
    if (error instanceof TransientFailure) return null;
    throw error;
  }
}

/** The line that says why the snapshot does not tell which checks are required; none when it does. */
function requiredChecksLines({ requiredChecks }: GithubSnapshot): string[] {
  if (requiredChecks === undefined) return ["required checks not read; fetch again for them"];
  const { branch, unread } = requiredChecks;
  if (unread.length === 0) return [];
  const of = branch ?? "the default branch";
  return [
    `required checks: GitHub did not let the token read the ${unread.join(" and ")} of ${of}`,
  ];
}

/** Writes `snapshot` to `out` through a temp file renamed over it (`writeSnapshotFile`). */
function writeSnapshot(out: Plan["out"], snapshot: GithubSnapshot): void {
  writeSnapshotFile(CALLER, out, serializeGithubSnapshot(snapshot));
}

/** The runs of `snapshot` without job data: unfinished, or not reached before a rate limit. */
const withoutJobs = (snapshot: GithubSnapshot) =>
  snapshot.runs.filter(({ attempts }) => attempts[0]?.jobs === undefined).length;

/** `<p> merged PRs and <r> workflow runs (<a> attempts, jobs of <j> runs)`. */
function counts(snapshot: GithubSnapshot): string {
  const attempts = snapshot.runs.reduce((sum, run) => sum + run.attempts.length, 0);
  const jobs = snapshot.runs.length - withoutJobs(snapshot);
  return `${String(snapshot.pulls.length)} merged PRs and ${String(snapshot.runs.length)} workflow runs (${String(attempts)} attempts, jobs of ${String(jobs)} runs)`;
}

/** The snapshot of what `progress` holds from `since` on; refuses data that breaks the schema. */
function snapshotOf(plan: Plan, since: string, pulls: SnapshotPull[], progress: Progress) {
  const repo = `${plan.owner}/${plan.name}`;
  try {
    return buildGithubSnapshot({
      repo,
      since,
      fetchedAt: plan.fetchedAt,
      requiredChecks: progress.requiredChecks,
      pulls,
      runs: progress.runs,
    });
  } catch (error) {
    if (!(error instanceof GithubSnapshotError)) throw error;
    return refuse("the fetched data breaks the snapshot schema; nothing written:", ...error.issues);
  }
}

/**
 * How a stop before the jobs is told: its first line, and the advice that ends the last one: after
 * the reset for a rate limit; with a higher budget for `--max-calls`, since the same budget makes
 * the same calls again (runs without jobs are not reused) and stops at the same request.
 */
function stopWords(limit: RateLimited, calls: number) {
  if (limit instanceof CallBudgetSpent) {
    const first = `--max-calls ${String(limit.maxCalls)} reached before ${limit.call}; not sent`;
    return { first, again: "run it with a higher --max-calls" };
  }
  const again = `run the same command again after ${limit.resetAt ?? "the rate limit resets"}`;
  const first = `${limit.call} rate limit reached after ${String(calls)} API calls; it resets at ${limit.resetAt ?? "a time GitHub did not name"}; not retried`;
  return { first, again };
}

/**
 * After a rate limit or the `--max-calls` budget: writes the complete days if there are any, but
 * not over a longer snapshot `progress.keep` protects, and says how to go on.
 */
function stopAtRateLimit(limit: RateLimited, plan: Plan, calls: number, progress: Progress): never {
  const { first, again } = stopWords(limit, calls);
  const stop = (...lines: string[]): never => {
    throw new (isGithubLimit(limit) ? RateLimitStop : MetricsFailure)(prefixed(lines));
  };
  const from = progress.completeFrom;
  if (progress.pulls === null || from === null) {
    return stop(
      first,
      `nothing written: no part of the range was complete; ${plan.out.shown} stays as it was; ${again}`,
    );
  }
  if (outlasts(progress.keep, from, plan.fetchedAt)) {
    return stop(
      first,
      `nothing written: only ${from} to ${plan.fetchedAt.slice(0, 10)} were complete; ${plan.out.shown} reaches back to ${String(progress.keep?.since)} and stays as it was; ${again}`,
    );
  }
  const snapshot = snapshotOf(plan, from, progress.pulls, progress);
  writeSnapshot(plan.out, snapshot);
  return stop(
    first,
    `wrote ${plan.out.shown} for ${from} to ${plan.fetchedAt.slice(0, 10)} only (${counts(snapshot)}); ${again} for the range from ${plan.since}`,
  );
}

/** The last line after a stop in the jobs calls: how many runs lack jobs and how to go on. */
function jobsStopLine(limit: RateLimited, snapshot: GithubSnapshot): string {
  const lacking = `${String(withoutJobs(snapshot))} runs without jobs`;
  if (limit instanceof CallBudgetSpent) {
    return `--max-calls ${String(limit.maxCalls)} reached: ${lacking}; fetch again for their jobs`;
  }
  const after = limit.resetAt ?? "the rate limit resets (GitHub named no time)";
  return `rate limit reached: ${lacking}; fetch again after ${after}`;
}

/**
 * The lines after the counts: each jobs call `skipped` (a 5xx or no answer after the retries),
 * then how many runs lack jobs, then the stop in the jobs calls, if any, which counts them too.
 */
function jobsLines(
  skipped: readonly TransientFailure[],
  limit: RateLimited | null,
  snapshot: GithubSnapshot,
): string[] {
  const lines = skipped.map((failure) => `${failure.message}; the run is kept without jobs`);
  if (skipped.length > 0) {
    lines.push(
      `${String(skipped.length)} jobs calls failed: ${String(withoutJobs(snapshot))} runs without jobs; fetch again for their jobs`,
    );
  }
  if (limit !== null) lines.push(jobsStopLine(limit, snapshot));
  return lines;
}

/**
 * Fetches everything `plan` names, reusing finished runs of `kept.previous`; on a rate limit or the
 * budget before the runs are complete, `stopAtRateLimit`. Either during the calls that come last,
 * for the required checks and the jobs, ends them: the snapshot keeps what they got, and the stop
 * is returned with it, as are the runs whose jobs call failed after the client's retries (kept
 * without jobs). A 5xx or no answer on the required checks leaves those out; anywhere else it
 * fails the fetch.
 */
async function fetchSnapshot(
  api: GithubApi,
  plan: Plan,
  kept: Pick<Progress, "previous" | "keep">,
) {
  const progress: Progress = { pulls: null, runs: [], completeFrom: null, reused: 0, ...kept };
  let pulls: SnapshotPull[];
  try {
    pulls = await fetchPulls(api, plan);
    progress.pulls = pulls;
    await fetchRuns(api, plan, progress);
  } catch (error) {
    if (error instanceof RateLimited) stopAtRateLimit(error, plan, api.calls, progress);
    throw error;
  }
  const stopped = await readRequiredChecks(api, plan, progress);
  const jobs =
    stopped === null
      ? await fetchJobs(api, `/repos/${plan.owner}/${plan.name}/actions/runs`, progress.runs)
      : { runs: progress.runs, limit: stopped, skipped: [] };
  progress.runs = jobs.runs;
  const snapshot = snapshotOf(plan, plan.since, pulls, progress);
  return { snapshot, reused: progress.reused, limit: jobs.limit, skipped: jobs.skipped };
}

function defaultContext(): FetchContext {
  return {
    cwd: process.cwd(),
    env: process.env,
    fetch: (url, init) => fetch(url, init),
    now: () => new Date(),
    wait: pause,
    log: (line) => {
      console.log(line);
    },
    error: (line) => {
      console.error(line);
    },
  };
}

/**
 * What a stop at GitHub's rate limit prints under `--allow-rate-limit`: `lines` as one warning of
 * GitHub Actions, which shows it on the run.
 */
function limitWarning(lines: readonly string[]): string {
  const text = `metrics fetch stopped at the rate limit: ${lines.join(" ")}`;
  return `::warning::${text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A")}`;
}

/**
 * Checks `options`, fetches, writes the snapshot and gives the lines to print. `seen` gets the
 * token as soon as it is read, so a failure after that can blank it out.
 */
async function fetchLines(
  options: FetchOptions,
  context: FetchContext,
  seen: (token: string) => void,
): Promise<string[]> {
  const maxCalls = callBudget(options.maxCalls);
  const plan = planSnapshotFetch(CALLER, GITHUB_SNAPSHOT_PATH, options, context);
  seen(plan.token);
  const api = new GithubApi({
    ...CALLER,
    base: plan.base,
    token: plan.token,
    fetch: context.fetch,
    now: () => context.now().getTime(),
    wait: context.wait,
    ...(maxCalls === null ? {} : { maxCalls }),
  });
  const previous = previousRuns(plan.out.path, `${plan.owner}/${plan.name}`);
  const { snapshot, reused, limit, skipped } = await fetchSnapshot(api, plan, {
    previous: previous.runs,
    keep: options.allowRateLimit === true ? previous.covers : null,
  });
  writeSnapshot(plan.out, snapshot);
  const note = previous.note === null ? "" : ` (${plan.out.shown} ${previous.note})`;
  const lines = [
    `fetched ${counts(snapshot)} of ${snapshot.repo} since ${snapshot.since}: ${plan.out.shown}`,
    `reused ${String(reused)} runs${note}`,
    `${String(api.calls)} API calls`,
    ...requiredChecksLines(snapshot),
    ...jobsLines(skipped, limit, snapshot),
  ];
  if (options.allowRateLimit === true && limit !== null && isGithubLimit(limit)) {
    lines.push(limitWarning([jobsStopLine(limit, snapshot)]));
  }
  return lines;
}

/**
 * `aletha metrics fetch`: writes the snapshot and prints its counts; a refusal goes to `error`,
 * with the token blanked out. With `allowRateLimit` GitHub's rate limit is a warning on `log` and
 * no failure; every other refusal, `--max-calls` among them, fails as without it. Returns the exit
 * code.
 */
export async function runFetch(
  options: FetchOptions,
  context: FetchContext = defaultContext(),
): Promise<number> {
  let token = "";
  const blanked = (line: string) => (token === "" ? line : line.replaceAll(token, "***"));
  try {
    const lines = await fetchLines(options, context, (read) => (token = read));
    for (const line of lines) context.log(blanked(line));
    return 0;
  } catch (error) {
    if (!(error instanceof MetricsFailure) && !(error instanceof GithubFailure)) throw error;
    const lines = error.lines.map(blanked);
    for (const line of lines) context.error(line);
    if (options.allowRateLimit !== true || !(error instanceof RateLimitStop)) return 1;
    context.log(limitWarning(lines));
    return 0;
  }
}
