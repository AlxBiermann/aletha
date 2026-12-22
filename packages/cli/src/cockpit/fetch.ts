import {
  OPEN_PULLS_QUERY,
  OPEN_SNAPSHOT_PATH,
  OpenSnapshotError,
  evidenceDir,
  graphqlUrl,
  issueFromBranch,
  joinedLists,
  openEvidence,
  openPullPageQuery,
  parseBundleListing,
  parseFileContent,
  parseOpenPullPage,
  parseOpenPullsPage,
  parseTicketAuthor,
  serializeOpenSnapshot,
} from "@aletha/core";
import type {
  ListedOpenPull,
  OpenPull,
  OpenPullsPage,
  OpenRequired,
  OpenSnapshot,
} from "@aletha/core";
import {
  CallBudgetSpent,
  GithubApi,
  GithubFailure,
  RateLimited,
  branchRequiredChecks,
  callBudget,
  pause,
  planSnapshotFetch,
  writeSnapshotFile,
} from "../github/index.ts";
import type { FetchFn, GithubCaller, SnapshotFetchPlan } from "../github/index.ts";
import { LocalError, workTreeTop } from "../local/index.ts";
import { MetricsFailure } from "../metrics/index.ts";
import { CockpitFailure, defaultPolicy } from "./repository.ts";

const CALLER: GithubCaller = {
  command: "cockpit fetch",
  userAgent: "aletha-cockpit-fetch",
  access:
    "the token needs read access to Pull requests, Issues, Checks, Commit statuses and Contents",
};

export interface OpenFetchOptions {
  readonly repo?: string;
  readonly out?: string;
  readonly apiUrl: string;
  /** `--max-calls <n>`: at most this many requests; the next one stops the fetch unsent. */
  readonly maxCalls?: string;
}

/** What `runOpenFetch` reads besides the options; tests pass a stub `fetch` and a fixed clock. */
export interface OpenFetchContext {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly fetch: FetchFn;
  readonly now: () => Date;
  readonly wait: (ms: number) => Promise<void>;
  readonly log: (line: string) => void;
  readonly error: (line: string) => void;
}

/** One fetch: its client, the repository, its GraphQL address and the clone it runs in. */
interface Session {
  readonly api: GithubApi;
  readonly plan: SnapshotFetchPlan;
  readonly graphql: URL;
  /** The top folder of the clone, whose default branch says what a ticket branch is. */
  readonly root: string;
}

/** What the first page says of the repository: its page and the prefix of its ticket branches. */
interface Repository {
  readonly url: string;
  readonly branchPrefix: string;
}

function refuse(...lines: string[]): never {
  throw new GithubFailure(lines.map((line) => `${CALLER.command}: ${line}`));
}

/** What `read` returns; null when GitHub answered 404. */
async function found<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof GithubFailure && error.status === 404) return null;
    throw error;
  }
}

/** The lists of `listed` with every further page, read at the same head. */
async function wholeLists({ api, plan, graphql }: Session, url: string, listed: ListedOpenPull) {
  const { number, headSha: head } = listed.pull;
  let lists = listed.lists;
  let [next, ...waiting] = lists.more;
  while (next !== undefined) {
    const variables = { owner: plan.owner, name: plan.name, number, cursor: next.cursor };
    const query = openPullPageQuery(next.list);
    const page = await api.graphql(graphql, { query, variables }, (json) =>
      parseOpenPullPage(json, { head, url }),
    );
    if (page === null) {
      return refuse(
        `the head of #${String(number)} moved while it was read; nothing written; run the same command again`,
      );
    }
    lists = joinedLists(lists, page);
    [next, ...waiting] = [...page.more, ...waiting];
  }
  return lists;
}

/** Who wrote ticket `number`; `unknown` when GitHub does not show it to the token. */
async function ticketAuthor({ api, plan }: Session, number: number) {
  const url = api.url(`/repos/${plan.owner}/${plan.name}/issues/${String(number)}`);
  const author = await found(async () => (await api.get(url, parseTicketAuthor)).value);
  return author ?? "unknown";
}

/**
 * The evidence of ticket `issue` at the commit `head`: the listing of its folder, then its
 * `evidence.json`. No other file is requested.
 */
async function evidenceAt({ api, plan }: Session, issue: number, head: string) {
  const folder = `/repos/${plan.owner}/${plan.name}/contents/${evidenceDir(issue).slice(0, -1)}`;
  const listing = await found(
    async () => (await api.get(api.url(folder, { ref: head }), parseBundleListing)).value,
  );
  if (listing === "no folder") return openEvidence(issue, "", []);
  if (listing?.some(({ name, isFile }) => isFile && name === "evidence.json") !== true) {
    return { state: "none" as const };
  }
  const file = api.url(`${folder}/evidence.json`, { ref: head });
  const { value: content } = await api.get(file, parseFileContent);
  const text = content === null ? null : Buffer.from(content, "base64").toString("utf8");
  return openEvidence(issue, text, listing);
}

/** The pull request as the snapshot holds it, with its further pages, ticket and evidence. */
async function openPull(
  session: Session,
  { url, branchPrefix }: Repository,
  listed: ListedOpenPull,
): Promise<OpenPull> {
  const { pull } = listed;
  const { files, reviews, unresolvedThreads, evidencePage, checks } = await wholeLists(
    session,
    url,
    listed,
  );
  const number = issueFromBranch(pull.headBranch, branchPrefix);
  return {
    ...pull,
    files: files.map(({ path }) => path),
    renamed: files.filter(({ renamed }) => renamed).map(({ path }) => path),
    checks: [...checks],
    reviews: [...reviews],
    unresolvedThreads,
    evidencePage,
    ticket: number === null ? null : { number, author: await ticketAuthor(session, number) },
    evidence: number === null ? { state: "none" } : await evidenceAt(session, number, pull.headSha),
  };
}

/**
 * The checks each base branch of `pulls` requires. A workflow a ruleset requires is left out: its
 * rule names a file, and no check run says which file it came from.
 */
async function requiredOf({ api, plan }: Session, pulls: readonly OpenPull[]) {
  const required: OpenRequired[] = [];
  for (const base of [...new Set(pulls.map((pull) => pull.base))].sort()) {
    const found = await branchRequiredChecks(api, `/repos/${plan.owner}/${plan.name}`, base);
    const names = found.checks.map(({ context }) => context);
    const checks = [...new Set(names.filter((name) => !name.startsWith(".github/workflows/")))];
    required.push({ base, known: found.unread.length === 0, checks: checks.sort() });
  }
  return required;
}

/** Every open pull request, page by page; one a shifting page lists twice counts once. */
async function fetchOpen(session: Session): Promise<OpenSnapshot> {
  const { api, plan, graphql, root } = session;
  let branchPrefix: string | null = null;
  const pulls = new Map<number, OpenPull>();
  let cursor: string | null = null;
  for (;;) {
    const variables = { owner: plan.owner, name: plan.name, cursor };
    const page: OpenPullsPage = await api.graphql(
      graphql,
      { query: OPEN_PULLS_QUERY, variables },
      parseOpenPullsPage,
    );
    // The default branch's policy, as the queue reads it: never that of a checked-out pull request.
    branchPrefix ??= defaultPolicy(CALLER.command, page.defaultBranch, root).branchPrefix;
    const repository = { url: page.url, branchPrefix };
    for (const listed of page.pulls) {
      pulls.set(listed.pull.number, await openPull(session, repository, listed));
    }
    cursor = page.next;
    if (cursor !== null) continue;
    return {
      schema: 1,
      repo: `${plan.owner}/${plan.name}`,
      url: page.url,
      defaultBranch: page.defaultBranch,
      fetchedAt: plan.fetchedAt,
      required: await requiredOf(session, [...pulls.values()]),
      pulls: [...pulls.values()],
    };
  }
}

/** The lines after a stop: a part of the queue would hide what is missing, so none is written. */
function stopLines(limit: RateLimited, calls: number, shown: string): string[] {
  const kept = `nothing written; ${shown} stays as it was`;
  if (limit instanceof CallBudgetSpent) {
    return [
      `--max-calls ${String(limit.maxCalls)} reached before ${limit.call}; not sent`,
      `${kept}; run it with a higher --max-calls`,
    ];
  }
  const reset = limit.resetAt ?? "a time GitHub did not name";
  return [
    `${limit.call} rate limit reached after ${String(calls)} API calls; it resets at ${reset}; not retried`,
    `${kept}; run the same command again after that`,
  ];
}

/** The snapshot of `session` as text; a stop or data that breaks the schema is a refusal. */
async function snapshotText(session: Session): Promise<{ text: string; open: OpenSnapshot }> {
  try {
    const open = await fetchOpen(session);
    return { open, text: serializeOpenSnapshot(open) };
  } catch (error) {
    if (error instanceof RateLimited) {
      return refuse(...stopLines(error, session.api.calls, session.plan.out.shown));
    }
    if (error instanceof OpenSnapshotError) {
      return refuse(
        "the fetched data breaks the snapshot schema; nothing written:",
        ...error.issues,
      );
    }
    throw error;
  }
}

function defaultContext(): OpenFetchContext {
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

/** The lines of a refusal of the client, the clone or its policy; anything else is thrown on. */
function linesOf(error: unknown): readonly string[] {
  if (error instanceof LocalError) return [`${CALLER.command}: ${error.message}`];
  const known =
    error instanceof GithubFailure ||
    error instanceof CockpitFailure ||
    error instanceof MetricsFailure;
  if (!known) throw error;
  return error.lines;
}

/** `fetched 3 open pull requests (2 with evidence) of <repo>: <file>`. */
function fetchedLine({ pulls, repo }: OpenSnapshot, shown: string): string {
  const proven = pulls.filter(({ evidence }) => evidence.state !== "none").length;
  return `fetched ${String(pulls.length)} open pull requests (${String(proven)} with evidence) of ${repo}: ${shown}`;
}

/**
 * `aletha cockpit fetch`: writes the snapshot of the open pull requests and prints its counts; a
 * refusal goes to `error` with the token blanked out and leaves an older snapshot as it is.
 * Returns the exit code.
 */
export async function runOpenFetch(
  options: OpenFetchOptions,
  context: OpenFetchContext = defaultContext(),
): Promise<number> {
  let token = "";
  try {
    const maxCalls = callBudget(CALLER, options.maxCalls);
    // The open ones have no first day; the shared steps want one, and today passes every check.
    const since = context.now().toISOString().slice(0, 10);
    const plan = planSnapshotFetch(CALLER, OPEN_SNAPSHOT_PATH, { ...options, since }, context);
    token = plan.token;
    const root = workTreeTop(context.cwd);
    const api = new GithubApi({
      ...CALLER,
      base: plan.base,
      token,
      fetch: context.fetch,
      now: () => context.now().getTime(),
      wait: context.wait,
      ...(maxCalls === null ? {} : { maxCalls }),
    });
    const graphql = new URL(graphqlUrl(plan.base));
    const { text, open } = await snapshotText({ api, plan, graphql, root });
    writeSnapshotFile(CALLER, plan.out, text);
    context.log(fetchedLine(open, plan.out.shown));
    context.log(`${String(api.calls)} API calls`);
    return 0;
  } catch (error) {
    for (const line of linesOf(error)) {
      context.error(token === "" ? line : line.replaceAll(token, "***"));
    }
    return 1;
  }
}
