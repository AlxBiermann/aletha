import {
  OPEN_PULLS_QUERY,
  OPEN_SNAPSHOT_PATH,
  OpenSnapshotError,
  graphqlUrl,
  parseOpenPullsPage,
  serializeOpenSnapshot,
} from "@aletha/core";
import type { OpenPull, OpenPullsPage, OpenSnapshot } from "@aletha/core";
import {
  CallBudgetSpent,
  GithubApi,
  GithubFailure,
  RateLimited,
  callBudget,
  pause,
  planSnapshotFetch,
  writeSnapshotFile,
} from "../github/index.ts";
import type { FetchFn, GithubCaller } from "../github/index.ts";
import { LocalError, workTreeTop } from "../local/index.ts";
import { MetricsFailure } from "../metrics/index.ts";
import { openPull, requiredOf } from "./fetch-pull.ts";
import type { PullSession } from "./fetch-pull.ts";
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

/** The fetch of a whole snapshot: how to read each pull request, and the clone it runs in. */
interface Session extends PullSession {
  /** The top folder of the clone, whose default branch says what a ticket branch is. */
  readonly root: string;
}

function refuse(...lines: string[]): never {
  throw new GithubFailure(lines.map((line) => `${CALLER.command}: ${line}`));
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

/** The context of the CLI: Node's `fetch`, the environment and the clock. */
export function fetchContext(): OpenFetchContext {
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
  context: OpenFetchContext = fetchContext(),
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
    const { text, open } = await snapshotText({
      command: CALLER.command,
      api,
      plan,
      graphql,
      root,
    });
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
