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
  serializeGithubSnapshot,
} from "@trellis/core";
import type {
  CollectedRun,
  GithubSnapshot,
  ListedRun,
  PullsPage,
  SnapshotPull,
} from "@trellis/core";
import { MetricsFailure, originUrl, repoRoot } from "./git.ts";
import { ACCESS, GithubApi, RateLimited } from "./github-api.ts";
import type { FetchFn, Reply } from "./github-api.ts";

/** GitHub lists at most this many results of one `created` query. */
const RESULT_CAP = 1000;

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

/** The runs collected so far and the oldest day from which on they are complete (null: none). */
interface Progress {
  pulls: SnapshotPull[] | null;
  readonly runs: CollectedRun[];
  completeFrom: string | null;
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
  // A blank variable counts as unset: it would be sent as `Bearer ` and blank every space when redacted.
  const variables = [context.env.GITHUB_TOKEN, context.env.GH_TOKEN];
  const token = variables.map((value) => value?.trim() ?? "").find((value) => value !== "") ?? "";
  if (token === "") {
    refuse(
      "no token: set GITHUB_TOKEN or GH_TOKEN in the environment; this command never creates or looks one up",
      ACCESS,
    );
  }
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

/** `runs` with their earlier attempts, one call per earlier attempt. */
async function withAttempts(api: GithubApi, plan: Plan, runs: readonly ListedRun[]) {
  const collected: CollectedRun[] = [];
  for (const { latest, ...run } of runs) {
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
    progress.runs.push(...(await withAttempts(api, plan, await listAll(api, first))));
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
    progress.runs.push(...(await withAttempts(api, plan, await listAll(api, page))));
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

/** `<p> merged PRs and <r> workflow runs (<a> attempts)`. */
function counts(snapshot: GithubSnapshot): string {
  const attempts = snapshot.runs.reduce((sum, run) => sum + run.attempts.length, 0);
  return `${String(snapshot.pulls.length)} merged PRs and ${String(snapshot.runs.length)} workflow runs (${String(attempts)} attempts)`;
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

/** Fetches everything `plan` names; on a rate limit, `stopAtRateLimit`. */
async function fetchSnapshot(api: GithubApi, plan: Plan): Promise<GithubSnapshot> {
  const progress: Progress = { pulls: null, runs: [], completeFrom: null };
  try {
    progress.pulls = await fetchPulls(api, plan);
    await fetchRuns(api, plan, progress);
  } catch (error) {
    if (error instanceof RateLimited) stopAtRateLimit(error, plan, api.calls, progress);
    throw error;
  }
  return snapshotOf(plan, plan.since, progress.pulls, progress);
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
    const api = new GithubApi({ base: plan.base, token, fetch: context.fetch, now });
    const snapshot = await fetchSnapshot(api, plan);
    writeSnapshot(plan.out, snapshot);
    context.log(
      `fetched ${counts(snapshot)} of ${snapshot.repo} since ${snapshot.since}: ${plan.out.shown}`,
    );
    context.log(`${String(api.calls)} API calls`);
    return 0;
  } catch (error) {
    if (!(error instanceof MetricsFailure)) throw error;
    for (const line of error.lines)
      context.error(token === "" ? line : line.replaceAll(token, "***"));
    return 1;
  }
}
