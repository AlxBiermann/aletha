// The GitHub API as the tests of `metrics fetch` see it: a stub `fetch` that answers from
// `fixtures/metrics/api/`, and the call of the command with it. The command is passed in, so this
// file loads none of it.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { FetchFn } from "../github/index.ts";

const API = resolve(import.meta.dirname, "../../../../fixtures/metrics/api");
export const fixture = (name: string) => readFileSync(join(API, name), "utf8");
export const TOKEN = "test-token-0d9e";
export const NOW = "2026-11-05T12:00:00Z";
export const RUNS = "/repos/acme/widgets/actions/runs";
export const ALL_RUNS = `${RUNS}?created=>=2026-11-01T00:00:00Z&per_page=100`;

/** A request the stub `fetch` received. */
interface Seen {
  readonly method: string;
  readonly url: URL;
  /** Path and query, decoded, as the CLI prints them. */
  readonly call: string;
  readonly headers: Headers;
  readonly body: string | null;
  readonly redirect: string | undefined;
}

export type Handler = (request: Seen) => Response;

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers });

/** A run of the runs list, as GitHub sends it. */
export function apiRun(id: number, created: string, attempt = 1) {
  return {
    id,
    path: ".github/workflows/gate.yml",
    event: "pull_request",
    head_branch: `topic/${String(id)}-x`,
    head_sha: "a".repeat(40),
    created_at: created,
    run_attempt: attempt,
    conclusion: "success",
    run_started_at: created,
    pull_requests: [],
  };
}

export const JOBS = "/jobs?filter=all&per_page=100";

/** The three calls for the required checks of the default branch, in order. */
export const REPO = "/repos/acme/widgets";
export const RULES = `${REPO}/rules/branches/main?per_page=100`;
export const BRANCH = `${REPO}/branches/main`;
export const CHECKS = [`GET ${REPO}`, `GET ${RULES}`, `GET ${BRANCH}`];

/**
 * The driver's API: two GraphQL pages, one runs page, one earlier attempt, what `main` requires,
 * the jobs of runs 501 and 500, no jobs for any other run; 404 otherwise.
 */
export const fixtures: Handler = ({ method, url, call, body }) => {
  if (method === "POST" && url.pathname.endsWith("/graphql")) {
    const first = (body ?? "").includes('"cursor":null');
    return json(fixture(first ? "graphql-page-1.json" : "graphql-page-2.json"));
  }
  const file = ANSWERS.find(([end]) => call.endsWith(end))?.[1];
  if (file !== undefined) return json(fixture(file));
  if (call.endsWith(JOBS)) return json({ total_count: 0, jobs: [] });
  return json({ message: "Not Found" }, 404);
};

/** The file of `fixtures/metrics/api/` that answers a GET whose call ends so. */
const ANSWERS: readonly (readonly [string, string])[] = [
  [ALL_RUNS, "runs-page-1.json"],
  [`${RUNS}/501/attempts/1`, "run-501-attempt-1.json"],
  [REPO, "repository.json"],
  [RULES, "branch-rules.json"],
  [BRANCH, "branch.json"],
  [`${RUNS}/501${JOBS}`, "run-501-jobs.json"],
  [`${RUNS}/500${JOBS}`, "run-500-jobs.json"],
];

/** `others`, but each call that ends with one of `paths` gets the error `status`. */
export const refusing =
  (paths: readonly string[], status: number, others: Handler = fixtures): Handler =>
  (request) =>
    paths.some((path) => request.call.endsWith(path))
      ? json({ message: "Resource not accessible by integration" }, status)
      : others(request);

/** The options of a call of the command: those of the drives, with any of them changed. */
const DEFAULTS = {
  repo: "acme/widgets",
  since: "2026-11-01",
  out: "snapshot.json",
  apiUrl: "https://api.github.com",
};
type Options = typeof DEFAULTS & { readonly maxCalls?: string };
type Environment = Readonly<Record<string, string | undefined>>;

/** What the command reads besides its options, as this stub gives it. */
interface StubContext {
  readonly cwd: string;
  readonly env: Environment;
  readonly fetch: FetchFn;
  readonly now: () => Date;
  readonly wait: (ms: number) => Promise<void>;
  readonly log: (line: string) => void;
  readonly error: (line: string) => void;
}

/** Where the command runs, and what differs from its default call. */
interface StubbedCall {
  readonly dir: string;
  readonly options?: Partial<Options> | undefined;
  readonly env?: Environment | undefined;
}

/** Runs `runFetch` in `dir` with a stub `fetch` that records every request and answers with `handler`. */
export async function stubbed(
  runFetch: (options: Options, context: StubContext) => Promise<number>,
  handler: Handler,
  { dir, options = {}, env = { GITHUB_TOKEN: TOKEN } }: StubbedCall,
) {
  const seen: Seen[] = [];
  const fetch: FetchFn = (url, init) => {
    const body = typeof init.body === "string" ? init.body : null;
    const request = {
      method: init.method ?? "GET",
      url,
      call: decodeURIComponent(`${url.pathname}${url.search}`),
      headers: new Headers(init.headers),
      body,
      redirect: init.redirect,
    };
    seen.push(request);
    return Promise.resolve(handler(request));
  };
  const out: string[] = [];
  const err: string[] = [];
  const waits: number[] = [];
  const context: StubContext = {
    cwd: dir,
    env,
    fetch,
    now: () => new Date(NOW),
    wait: (ms) => {
      waits.push(ms);
      return Promise.resolve();
    },
    log: (line) => out.push(line),
    error: (line) => err.push(line),
  };
  const all = { ...DEFAULTS, ...options };
  const code = await runFetch(all, context);
  const file = join(dir, all.out);
  const calls = seen.map((s) => `${s.method} ${s.call}`);
  return { code, out, err, seen, dir, file, calls, waits };
}

/** Above 1000 runs: one listing per day; 2026-11-05 has two pages, 11-04 one run, 11-03 none. */
export const daily =
  (limit?: (day: string) => Response | undefined): Handler =>
  (request) => {
    const created = request.url.searchParams.get("created") ?? "";
    if (!request.url.pathname.endsWith(RUNS)) return fixtures(request);
    if (created.startsWith(">=")) return json({ total_count: 1500, workflow_runs: [] });
    const day = created.slice(0, 10);
    const limited = limit?.(day);
    if (limited !== undefined) return limited;
    if (day === "2026-11-05" && request.url.searchParams.get("page") === "2") {
      return json({ total_count: 2, workflow_runs: [apiRun(906, "2026-11-05T10:00:00Z")] });
    }
    if (day === "2026-11-05") {
      const next = new URL(request.url);
      next.searchParams.set("page", "2");
      const runs = [apiRun(905, "2026-11-05T09:00:00Z")];
      return json({ total_count: 2, workflow_runs: runs }, 200, {
        link: `<${next.href}>; rel="next"`,
      });
    }
    const runs = day === "2026-11-04" ? [apiRun(904, "2026-11-04T09:00:00Z")] : [];
    return json({ total_count: runs.length, workflow_runs: runs });
  };
