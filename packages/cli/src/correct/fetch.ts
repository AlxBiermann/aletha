// `aletha correct fetch`: the pull requests of a GitHub repository with their reviews and review
// threads, as links and metadata, into a git-ignored snapshot that `collect --github` (#298) is to
// read offline. Talks to GitHub only through `../github/`.
import {
  CORRECTION_PULLS_QUERY,
  CORRECTION_REVIEWS_QUERY,
  CORRECTION_SNAPSHOT_PATH,
  CORRECTION_THREADS_QUERY,
  CorrectionSnapshotError,
  buildCorrectionSnapshot,
  completeFrom,
  graphqlUrl,
  pageEndsBefore,
  parseCorrectionPullsPage,
  parseReviewsPage,
  parseThreadsPage,
  serializeCorrectionSnapshot,
} from "@aletha/core";
import type {
  CollectedPull,
  CorrectionPullsPage,
  CorrectionSnapshot,
  PagedPull,
} from "@aletha/core";
import {
  GithubApi,
  GithubFailure,
  RateLimited,
  planSnapshotFetch,
  writeSnapshotFile,
} from "../github/index.ts";
import type { FetchFn, GithubCaller, SnapshotFetchPlan } from "../github/index.ts";

/** The client's settings for this command: what its messages start with, the access it needs. */
const CALLER: GithubCaller = {
  command: "correct fetch",
  userAgent: "aletha-correct-fetch",
  access:
    "the token needs read access to Pull requests and Contents (in a workflow: `permissions: { contents: read, pull-requests: read }`)",
};

export interface CorrectFetchOptions {
  readonly repo?: string;
  readonly since: string;
  readonly out?: string;
  readonly apiUrl: string;
}

/** What `runCorrectFetch` reads besides the options; tests pass a stub `fetch` and a fixed clock. */
export interface CorrectFetchContext {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly fetch: FetchFn;
  readonly now: () => Date;
  readonly log: (line: string) => void;
  readonly error: (line: string) => void;
}

/** A refusal of `correct fetch`: its lines go to stderr and the command exits 1. */
class FetchFailure extends Error {
  readonly lines: readonly string[];

  constructor(lines: readonly string[]) {
    super(lines.join("\n"));
    this.lines = lines;
  }
}

function refuse(...lines: string[]): never {
  throw new FetchFailure(lines.map((line) => `correct fetch: ${line}`));
}

/** A checked call: everything it needs before the first request. */
type Plan = SnapshotFetchPlan;

/**
 * The pull requests of whole pages read so far, and when the last of them was updated (null: no
 * page complete yet). Pages run from the latest update back.
 */
interface Progress {
  readonly pulls: CollectedPull[];
  lastRead: string | null;
}

/** `paged` with every further page of its reviews and threads, each by its own cursor. */
async function completed(api: GithubApi, plan: Plan, paged: PagedPull): Promise<CollectedPull> {
  const url = new URL(graphqlUrl(plan.base));
  const { owner, name } = plan;
  const { number } = paged.pull;
  const reviews = [...paged.pull.reviews];
  for (let cursor = paged.reviewsAfter; cursor !== null;) {
    const variables = { owner, name, number, cursor };
    const page = await api.graphql(url, { query: CORRECTION_REVIEWS_QUERY, variables }, (json) =>
      parseReviewsPage(json, paged.author),
    );
    reviews.push(...page.reviews);
    cursor = page.next;
  }
  const threads = [...paged.pull.threads];
  for (let cursor = paged.threadsAfter; cursor !== null;) {
    const variables = { owner, name, number, cursor };
    const page = await api.graphql(url, { query: CORRECTION_THREADS_QUERY, variables }, (json) =>
      parseThreadsPage(json, paged.author),
    );
    threads.push(...page.threads);
    cursor = page.next;
  }
  return { ...paged.pull, reviews, threads };
}

/**
 * The pull requests updated from `since` on into `progress`, page by page until a page ends
 * before `since`; a page counts only once its pulls have all their reviews and threads.
 */
async function fetchPulls(api: GithubApi, plan: Plan, progress: Progress): Promise<void> {
  const url = new URL(graphqlUrl(plan.base));
  const from = Date.parse(`${plan.since}T00:00:00Z`);
  let cursor: string | null = null;
  for (;;) {
    const variables = { owner: plan.owner, name: plan.name, cursor };
    const page: CorrectionPullsPage = await api.graphql(
      url,
      { query: CORRECTION_PULLS_QUERY, variables },
      parseCorrectionPullsPage,
    );
    const pulls: CollectedPull[] = [];
    for (const paged of page.pulls) {
      if (Date.parse(paged.pull.updatedAt) >= from) pulls.push(await completed(api, plan, paged));
    }
    progress.pulls.push(...pulls);
    progress.lastRead = page.pulls.at(-1)?.pull.updatedAt ?? progress.lastRead;
    if (page.next === null || pageEndsBefore(page, plan.since)) return;
    cursor = page.next;
  }
}

/** Writes `snapshot` to `out` through a temp file renamed over it (`writeSnapshotFile`). */
function writeSnapshot(out: Plan["out"], snapshot: CorrectionSnapshot): void {
  writeSnapshotFile(CALLER, out, serializeCorrectionSnapshot(snapshot));
}

/** `<p> pull requests (<r> reviews, <t> review threads)`. */
function counts(snapshot: CorrectionSnapshot): string {
  const reviews = snapshot.pulls.reduce((sum, pull) => sum + pull.reviews.length, 0);
  const threads = snapshot.pulls.reduce((sum, pull) => sum + pull.threads.length, 0);
  return `${String(snapshot.pulls.length)} pull requests (${String(reviews)} reviews, ${String(threads)} review threads)`;
}

/** The snapshot of `pulls` updated from `since` on; refuses data that breaks the schema. */
function snapshotOf(plan: Plan, since: string, pulls: readonly CollectedPull[]) {
  const repo = `${plan.owner}/${plan.name}`;
  try {
    return buildCorrectionSnapshot({ repo, since, fetchedAt: plan.fetchedAt, pulls });
  } catch (error) {
    if (!(error instanceof CorrectionSnapshotError)) throw error;
    return refuse("the fetched data breaks the snapshot schema; nothing written:", ...error.issues);
  }
}

/** After a rate limit: writes the complete days if there are any, says when and how to go on. */
function stopAtRateLimit(limit: RateLimited, plan: Plan, calls: number, progress: Progress): never {
  const after = limit.resetAt ?? "the rate limit resets";
  const first = `${limit.call} rate limit reached after ${String(calls)} API calls; it resets at ${limit.resetAt ?? "a time GitHub did not name"}; not retried`;
  const today = plan.fetchedAt.slice(0, 10);
  const from = completeFrom(progress.lastRead, today);
  if (from === null) {
    refuse(
      first,
      `nothing written: no whole day was complete; ${plan.out.shown} stays as it was; run the same command again after ${after}`,
    );
  }
  const snapshot = snapshotOf(plan, from, progress.pulls);
  writeSnapshot(plan.out, snapshot);
  refuse(
    first,
    `wrote ${plan.out.shown} for pull requests updated from ${from} to ${today} only (${counts(snapshot)}); run the same command again after ${after} for the range from ${plan.since}`,
  );
}

function defaultContext(): CorrectFetchContext {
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
 * `aletha correct fetch`: writes the snapshot and prints its counts; a refusal goes to `error`,
 * with the token blanked out. Returns the exit code.
 */
export async function runCorrectFetch(
  options: CorrectFetchOptions,
  context: CorrectFetchContext = defaultContext(),
): Promise<number> {
  let token = "";
  try {
    const plan = planSnapshotFetch(CALLER, CORRECTION_SNAPSHOT_PATH, options, context);
    token = plan.token;
    const now = () => context.now().getTime();
    const api = new GithubApi({ ...CALLER, base: plan.base, token, fetch: context.fetch, now });
    const progress: Progress = { pulls: [], lastRead: null };
    try {
      await fetchPulls(api, plan, progress);
    } catch (error) {
      if (error instanceof RateLimited) stopAtRateLimit(error, plan, api.calls, progress);
      throw error;
    }
    const snapshot = snapshotOf(plan, plan.since, progress.pulls);
    writeSnapshot(plan.out, snapshot);
    context.log(
      `fetched ${counts(snapshot)} of ${snapshot.repo} since ${snapshot.since}: ${plan.out.shown}`,
    );
    context.log(`${String(api.calls)} API calls`);
    return 0;
  } catch (error) {
    if (!(error instanceof FetchFailure) && !(error instanceof GithubFailure)) throw error;
    for (const line of error.lines) {
      context.error(token === "" ? line : line.replaceAll(token, "***"));
    }
    return 1;
  }
}
