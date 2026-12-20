// `aletha correct fetch`: the pull requests of a GitHub repository with their reviews and review
// threads, as links and metadata, into a git-ignored snapshot that `collect --github` (#298) is to
// read offline. Talks to GitHub only through `../github/`. The paging here also serves the private
// review-context capture (`fetch-context.ts`, #1135), which only swaps the queries.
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
  CollectedContextPull,
  CorrectionContextPullsPage,
  CorrectionSnapshot,
  PagedContextPull,
  ReviewText,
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
export const CALLER: GithubCaller = {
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
export class FetchFailure extends Error {
  readonly lines: readonly string[];

  constructor(lines: readonly string[]) {
    super(lines.join("\n"));
    this.lines = lines;
  }
}

export function refuse(...lines: string[]): never {
  throw new FetchFailure(lines.map((line) => `correct fetch: ${line}`));
}

/** A checked call: everything it needs before the first request. */
type Plan = SnapshotFetchPlan;

/**
 * The queries of one fetch and how their pages read. Both modes page alike; the metadata mode
 * sends #295's queries byte for byte and keeps no text.
 */
export interface FetchMode {
  readonly pullsQuery: string;
  readonly threadsQuery: string;
  readonly pullsPage: (json: unknown) => CorrectionContextPullsPage;
  readonly threadsPage: (
    json: unknown,
    author: string | null,
  ) => {
    readonly threads: CollectedContextPull["threads"];
    readonly next: string | null;
    readonly texts: readonly ReviewText[];
  };
}

/** The metadata snapshot's queries (#295): no body, hunk, title or other text. */
const METADATA: FetchMode = {
  pullsQuery: CORRECTION_PULLS_QUERY,
  threadsQuery: CORRECTION_THREADS_QUERY,
  pullsPage: (json) => {
    const page = parseCorrectionPullsPage(json);
    const pulls = page.pulls.map((paged) => ({ ...paged, pull: { ...paged.pull, texts: [] } }));
    return { pulls, next: page.next };
  },
  threadsPage: (json, author) => ({ ...parseThreadsPage(json, author), texts: [] }),
};

/**
 * The pull requests of whole pages read so far, and when the last of them was updated (null: no
 * page complete yet). Pages run from the latest update back.
 */
interface Progress {
  readonly pulls: CollectedContextPull[];
  lastRead: string | null;
}

/** What a stopped fetch has read so far and how it writes. */
interface Publishing {
  readonly progress: Progress;
  readonly publisher: Publisher;
}

/** What one fetch writes: how, where it is shown, and what a stop before any whole day says. */
export interface Publisher {
  /** Writes what `pulls` give from `since` on; returns their counts for the output. */
  readonly write: (since: string, pulls: readonly CollectedContextPull[]) => string;
  readonly shown: string;
  /** Why nothing was written leaves the file as it was: `<file> stays as it was`. */
  readonly unwritten: string;
  /** How to go on after a rate limit: `run the same command again`. */
  readonly again: string;
  /** What to know about the written file, said after each write; none for the metadata file. */
  readonly notice?: string;
}

/** `paged` with every further page of its reviews and threads, each by its own cursor. */
async function completed(
  api: GithubApi,
  plan: Plan,
  paged: PagedContextPull,
  mode: FetchMode,
): Promise<CollectedContextPull> {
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
  const texts = [...paged.pull.texts];
  for (let cursor = paged.threadsAfter; cursor !== null;) {
    const variables = { owner, name, number, cursor };
    const page = await api.graphql(url, { query: mode.threadsQuery, variables }, (json) =>
      mode.threadsPage(json, paged.author),
    );
    threads.push(...page.threads);
    texts.push(...page.texts);
    cursor = page.next;
  }
  return { ...paged.pull, reviews, threads, texts };
}

/**
 * The pull requests updated from `since` on into `progress`, page by page until a page ends
 * before `since`; a page counts only once its pulls have all their reviews and threads.
 */
async function fetchPulls(
  api: GithubApi,
  plan: Plan,
  progress: Progress,
  mode: FetchMode,
): Promise<void> {
  const url = new URL(graphqlUrl(plan.base));
  const from = Date.parse(`${plan.since}T00:00:00Z`);
  let cursor: string | null = null;
  for (;;) {
    const variables = { owner: plan.owner, name: plan.name, cursor };
    const page: CorrectionContextPullsPage = await api.graphql(
      url,
      { query: mode.pullsQuery, variables },
      mode.pullsPage,
    );
    const pulls: CollectedContextPull[] = [];
    for (const paged of page.pulls) {
      if (Date.parse(paged.pull.updatedAt) >= from) {
        pulls.push(await completed(api, plan, paged, mode));
      }
    }
    progress.pulls.push(...pulls);
    progress.lastRead = page.pulls.at(-1)?.pull.updatedAt ?? progress.lastRead;
    if (page.next === null || pageEndsBefore(page, plan.since)) return;
    cursor = page.next;
  }
}

/** `<p> pull requests (<r> reviews, <t> review threads)`. */
export function counts(snapshot: CorrectionSnapshot): string {
  const reviews = snapshot.pulls.reduce((sum, pull) => sum + pull.reviews.length, 0);
  const threads = snapshot.pulls.reduce((sum, pull) => sum + pull.threads.length, 0);
  return `${String(snapshot.pulls.length)} pull requests (${String(reviews)} reviews, ${String(threads)} review threads)`;
}

/**
 * Runs `build` on fetched data; data that breaks the schema is refused with its key paths, which
 * name keys and never a value.
 */
export function built<T>(build: () => T): T {
  try {
    return build();
  } catch (error) {
    if (!(error instanceof CorrectionSnapshotError)) throw error;
    return refuse("the fetched data breaks the snapshot schema; nothing written:", ...error.issues);
  }
}

/**
 * After a rate limit that stopped `api` while fetching `plan`: writes the complete days if there
 * are any, says when and how to go on.
 */
function stopAtRateLimit(
  limit: RateLimited,
  api: GithubApi,
  plan: Plan,
  publish: Publishing,
): never {
  const { progress, publisher } = publish;
  const calls = api.calls;
  const after = limit.resetAt ?? "the rate limit resets";
  const first = `${limit.call} rate limit reached after ${String(calls)} API calls; it resets at ${limit.resetAt ?? "a time GitHub did not name"}; not retried`;
  const today = plan.fetchedAt.slice(0, 10);
  const from = completeFrom(progress.lastRead, today);
  if (from === null) {
    refuse(
      first,
      `nothing written: no whole day was complete; ${publisher.unwritten}; ${publisher.again} after ${after}`,
    );
  }
  const written = publisher.write(from, progress.pulls);
  refuse(
    first,
    `wrote ${publisher.shown} for pull requests updated from ${from} to ${today} only (${written}); ${publisher.again} after ${after} for the range from ${plan.since}`,
    ...(publisher.notice === undefined ? [] : [publisher.notice]),
  );
}

/**
 * Fetches with `mode` and writes through `publisher`; returns the counts it wrote. A rate limit
 * writes only the complete days (`stopAtRateLimit`); nothing is written before all pages are in.
 */
export async function fetchAndWrite(
  api: GithubApi,
  plan: Plan,
  mode: FetchMode,
  publisher: Publisher,
): Promise<string> {
  const progress: Progress = { pulls: [], lastRead: null };
  try {
    await fetchPulls(api, plan, progress, mode);
  } catch (error) {
    if (error instanceof RateLimited) stopAtRateLimit(error, api, plan, { progress, publisher });
    throw error;
  }
  return publisher.write(plan.since, progress.pulls);
}

/** The metadata snapshot (#295) written to `out` through a temp file renamed over it. */
function snapshotPublisher(plan: Plan): Publisher {
  const repo = `${plan.owner}/${plan.name}`;
  return {
    write: (since, pulls) => {
      const data = { repo, since, fetchedAt: plan.fetchedAt, pulls };
      const snapshot = built(() => buildCorrectionSnapshot(data));
      writeSnapshotFile(CALLER, plan.out, serializeCorrectionSnapshot(snapshot));
      return counts(snapshot);
    },
    shown: plan.out.shown,
    unwritten: `${plan.out.shown} stays as it was`,
    again: "run the same command again",
  };
}

export function defaultContext(): CorrectFetchContext {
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

/** A client for `plan` with the context's `fetch` and clock. */
export function clientFor(plan: Plan, context: CorrectFetchContext): GithubApi {
  const now = () => context.now().getTime();
  return new GithubApi({
    ...CALLER,
    base: plan.base,
    token: plan.token,
    fetch: context.fetch,
    now,
  });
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
    const api = clientFor(plan, context);
    const written = await fetchAndWrite(api, plan, METADATA, snapshotPublisher(plan));
    context.log(
      `fetched ${written} of ${plan.owner}/${plan.name} since ${plan.since}: ${plan.out.shown}`,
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
