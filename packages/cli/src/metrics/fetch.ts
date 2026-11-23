import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  GithubSnapshotError,
  GITHUB_SNAPSHOT_PATH,
  PULLS_QUERY,
  REPO_NAME,
  buildGithubSnapshot,
  checkApiUrl,
  daysBack,
  githubRepo,
  graphqlUrl,
  isIsoDate,
  parseAttempt,
  parsePullsPage,
  parseRunsPage,
  pullsEndBefore,
  reusableRun,
  serializeGithubSnapshot,
} from "@trellis/core";
import type {
  CollectedRun,
  GithubSnapshot,
  ListedRun,
  PullsPage,
  SnapshotPull,
  SnapshotRun,
} from "@trellis/core";
import { MetricsFailure, originUrl, repoRoot } from "./git.ts";
import { GithubApi, GithubFailure, RateLimited, githubToken } from "../github/index.ts";
import type { FetchFn, GithubCaller, Reply } from "../github/index.ts";
import { fetchJobs, previousRuns } from "./jobs.ts";

/** GitHub lists at most this many results of one `created` query. */
const RESULT_CAP = 1000;

/** The client's settings for this command: what its messages start with, the access it needs. */
const CALLER: GithubCaller = {
  command: "metrics fetch",
  userAgent: "trellis-metrics-fetch",
  access:
    "the token needs read access to Pull requests, Actions and Contents (in a workflow: `permissions: { contents: read, pull-requests: read, actions: read }`)",
};

export interface FetchOptions {
  readonly repo?: string;
  readonly since: string;
  readonly out?: string;
  readonly apiUrl: string;
}

/** What `runFetch` reads besides the options; tests pass a stub `fetch` and a fixed clock. */
export interface FetchContext {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly fetch: FetchFn;
  readonly now: () => Date;
  readonly log: (line: string) => void;
  readonly error: (line: string) => void;
}

/** A checked `metrics fetch` call: everything it needs before the first request. */
interface Plan {
  readonly owner: string;
  readonly name: string;
  readonly since: string;
  readonly fetchedAt: string;
  readonly base: string;
  readonly token: string;
  readonly out: { readonly path: string; readonly shown: string };
}

/**
 * The runs collected so far, the oldest day from which on they are complete (null: none), the
 * runs of the snapshot `--out` held before by id, and how many of them were reused.
 */
interface Progress {
  pulls: SnapshotPull[] | null;
  runs: CollectedRun[];
  completeFrom: string | null;
  readonly previous: ReadonlyMap<number, SnapshotRun>;
  reused: number;
}

function refuse(...lines: string[]): never {
  throw new MetricsFailure(lines.map((line) => `metrics fetch: ${line}`));
}

/** `--repo`, or the GitHub repository of the `origin` remote. */
function repoOf(option: string | undefined, cwd: string): string {
  if (option !== undefined) {
    if (!REPO_NAME.test(option)) refuse(`--repo ${JSON.stringify(option)} is not <owner>/<name>`);
    return option;
  }
  const remote = originUrl(cwd);
  const github = remote === null ? null : githubRepo(remote);
  if (github === null) {
    refuse("--repo <owner/name> is required: there is no origin remote on GitHub here");
  }
  return `${github.owner}/${github.repo}`;
}

/** The snapshot file: `--out` from `cwd`, or the default path at the repository root. */
function outOf(option: string | undefined, cwd: string): Plan["out"] {
  if (option !== undefined) return { path: resolve(cwd, option), shown: option };
  const root = repoRoot(cwd);
  if (root === null) refuse("--out <file> is required outside a git repository");
  return { path: join(root, GITHUB_SNAPSHOT_PATH), shown: GITHUB_SNAPSHOT_PATH };
}

/**
 * Checks the options in this order, each refusal before anything is sent: `--since`, `--repo`,
 * `--api-url` (before the token is read), the token, `--out`.
 */
function planFetch(options: FetchOptions, context: FetchContext): Plan {
  const fetchedAt = context
    .now()
    .toISOString()
    .replace(/\.\d+Z$/, "Z");
  const { since } = options;
  if (!isIsoDate(since)) refuse(`--since ${JSON.stringify(since)} is not a real YYYY-MM-DD date`);
  if (since > fetchedAt.slice(0, 10)) refuse(`--since ${since} is after today (UTC)`);
  const [owner = "", name = ""] = repoOf(options.repo, context.cwd).split("/");
  const api = checkApiUrl(options.apiUrl);
  if ("problem" in api) refuse(api.problem);
  const token = githubToken(context.env, CALLER);
  const out = outOf(options.out, context.cwd);
  return { owner, name, since, fetchedAt, base: api.base, token, out };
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

/** Writes `snapshot` to a temp file next to the target, then renames it over the target. */
function writeSnapshot(out: Plan["out"], snapshot: GithubSnapshot): void {
  const temp = `${out.path}.${String(process.pid)}.tmp`;
  try {
    mkdirSync(dirname(out.path), { recursive: true });
    writeFileSync(temp, serializeGithubSnapshot(snapshot));
    renameSync(temp, out.path);
  } catch (error) {
    rmSync(temp, { force: true });
    refuse(`cannot write ${out.shown}: ${error instanceof Error ? error.message : String(error)}`);
  }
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
      pulls,
      runs: progress.runs,
    });
  } catch (error) {
    if (!(error instanceof GithubSnapshotError)) throw error;
    return refuse("the fetched data breaks the snapshot schema; nothing written:", ...error.issues);
  }
}

/** After a rate limit: writes the complete days if there are any, says when and how to go on. */
function stopAtRateLimit(limit: RateLimited, plan: Plan, calls: number, progress: Progress): never {
  const after = limit.resetAt ?? "the rate limit resets";
  const first = `${limit.call} rate limit reached after ${String(calls)} API calls; it resets at ${limit.resetAt ?? "a time GitHub did not name"}; not retried`;
  const from = progress.completeFrom;
  if (progress.pulls === null || from === null) {
    refuse(
      first,
      `nothing written: no part of the range was complete; ${plan.out.shown} stays as it was; run the same command again after ${after}`,
    );
  }
  const snapshot = snapshotOf(plan, from, progress.pulls, progress);
  writeSnapshot(plan.out, snapshot);
  refuse(
    first,
    `wrote ${plan.out.shown} for ${from} to ${plan.fetchedAt.slice(0, 10)} only (${counts(snapshot)}); run the same command again after ${after} for the range from ${plan.since}`,
  );
}

/**
 * Fetches everything `plan` names, reusing finished runs of `previous`; on a rate limit before
 * the jobs, `stopAtRateLimit`. A rate limit during the jobs calls ends them: the snapshot keeps
 * what they got, and the limit is returned with it.
 */
async function fetchSnapshot(api: GithubApi, plan: Plan, previous: Progress["previous"]) {
  const progress: Progress = { pulls: null, runs: [], completeFrom: null, previous, reused: 0 };
  let pulls: SnapshotPull[];
  try {
    pulls = await fetchPulls(api, plan);
    progress.pulls = pulls;
    await fetchRuns(api, plan, progress);
  } catch (error) {
    if (error instanceof RateLimited) stopAtRateLimit(error, plan, api.calls, progress);
    throw error;
  }
  const jobs = await fetchJobs(
    api,
    `/repos/${plan.owner}/${plan.name}/actions/runs`,
    progress.runs,
  );
  progress.runs = jobs.runs;
  const snapshot = snapshotOf(plan, plan.since, pulls, progress);
  return { snapshot, reused: progress.reused, limit: jobs.limit };
}

function defaultContext(): FetchContext {
  return {
    cwd: process.cwd(),
    env: process.env,
    fetch: (url, init) => fetch(url, init),
    now: () => new Date(),
    log: (line) => {
      console.log(line);
    },
    error: (line) => {
      console.error(line);
    },
  };
}

/**
 * `trellis metrics fetch`: writes the snapshot and prints its counts; a refusal goes to `error`,
 * with the token blanked out. Returns the exit code.
 */
export async function runFetch(
  options: FetchOptions,
  context: FetchContext = defaultContext(),
): Promise<number> {
  let token = "";
  try {
    const plan = planFetch(options, context);
    token = plan.token;
    const now = () => context.now().getTime();
    const api = new GithubApi({ ...CALLER, base: plan.base, token, fetch: context.fetch, now });
    const previous = previousRuns(plan.out.path, `${plan.owner}/${plan.name}`);
    const { snapshot, reused, limit } = await fetchSnapshot(api, plan, previous.runs);
    writeSnapshot(plan.out, snapshot);
    context.log(
      `fetched ${counts(snapshot)} of ${snapshot.repo} since ${snapshot.since}: ${plan.out.shown}`,
    );
    const note = previous.note === null ? "" : ` (${plan.out.shown} ${previous.note})`;
    context.log(`reused ${String(reused)} runs${note}`);
    context.log(`${String(api.calls)} API calls`);
    if (limit !== null) {
      const after = limit.resetAt ?? "the rate limit resets (GitHub named no time)";
      context.log(
        `rate limit reached: ${String(withoutJobs(snapshot))} runs without jobs; fetch again after ${after}`,
      );
    }
    return 0;
  } catch (error) {
    if (!(error instanceof MetricsFailure) && !(error instanceof GithubFailure)) throw error;
    for (const line of error.lines)
      context.error(token === "" ? line : line.replaceAll(token, "***"));
    return 1;
  }
}
