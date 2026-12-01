import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PULLS_QUERY, parseGithubSnapshot, serializeGithubSnapshot } from "@aletha/core";
import { afterEach, describe, expect, it } from "vitest";
import { runFetch } from "./fetch.ts";
import type { FetchContext, FetchOptions } from "./fetch.ts";
import type { FetchFn } from "../github/index.ts";

const API = resolve(import.meta.dirname, "../../../../fixtures/metrics/api");
const fixture = (name: string) => readFileSync(join(API, name), "utf8");
const TOKEN = "test-token-0d9e";
const NOW = "2026-11-05T12:00:00Z";
const RUNS = "/repos/acme/widgets/actions/runs";
const ALL_RUNS = `${RUNS}?created=>=2026-11-01T00:00:00Z&per_page=100`;

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-fetch-")));
  temps.push(dir);
  return dir;
}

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

type Handler = (request: Seen) => Response;

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers });

/** A run of the runs list, as GitHub sends it. */
function apiRun(id: number, created: string, attempt = 1) {
  return {
    id,
    path: ".github/workflows/gate.yml",
    event: "pull_request",
    head_branch: `agent/${String(id)}-x`,
    head_sha: "a".repeat(40),
    created_at: created,
    run_attempt: attempt,
    conclusion: "success",
    run_started_at: created,
    pull_requests: [],
  };
}

const JOBS = "/jobs?filter=all&per_page=100";

/**
 * The driver's API: two GraphQL pages, one runs page, one earlier attempt, the jobs of runs 501
 * and 500, no jobs for any other run; 404 otherwise.
 */
const fixtures: Handler = ({ method, url, call, body }) => {
  if (method === "POST" && url.pathname.endsWith("/graphql")) {
    const first = (body ?? "").includes('"cursor":null');
    return json(fixture(first ? "graphql-page-1.json" : "graphql-page-2.json"));
  }
  if (call.endsWith(ALL_RUNS)) return json(fixture("runs-page-1.json"));
  if (call.endsWith(`${RUNS}/501/attempts/1`)) return json(fixture("run-501-attempt-1.json"));
  if (call.endsWith(`${RUNS}/501${JOBS}`)) return json(fixture("run-501-jobs.json"));
  if (call.endsWith(`${RUNS}/500${JOBS}`)) return json(fixture("run-500-jobs.json"));
  if (call.endsWith(JOBS)) return json({ total_count: 0, jobs: [] });
  return json({ message: "Not Found" }, 404);
};

/** Runs `metrics fetch` with a stub `fetch` that records every request and answers with `handler`. */
async function fetchWith(
  handler: Handler,
  options: Partial<FetchOptions> = {},
  env: FetchContext["env"] = { GITHUB_TOKEN: TOKEN },
) {
  const dir = tempDir();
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
  const context: FetchContext = {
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
  const all = {
    repo: "acme/widgets",
    since: "2026-11-01",
    out: "snapshot.json",
    apiUrl: "https://api.github.com",
    ...options,
  };
  const code = await runFetch(all, context);
  const file = join(dir, all.out);
  const calls = seen.map((s) => `${s.method} ${s.call}`);
  return { code, out, err, seen, dir, file, calls, waits };
}

/** The snapshot in `file`, through the schema every reader uses. */
const snapshotIn = (file: string) => parseGithubSnapshot(JSON.parse(readFileSync(file, "utf8")));

/** The expected snapshot of the driver with this test's `fetchedAt`, as file text. */
function expectedText(): string {
  const expected: unknown = JSON.parse(fixture("expected-snapshot.json"));
  if (typeof expected !== "object" || expected === null) throw new Error("fixture is no object");
  return serializeGithubSnapshot(parseGithubSnapshot({ ...expected, fetchedAt: NOW }));
}

/** Above 1000 runs: one listing per day; 2026-11-05 has two pages, 11-04 one run, 11-03 none. */
const daily =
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

describe("metrics fetch: the calls", () => {
  it("pages PRs until a page ends before --since, lists runs, fetches earlier attempts and the jobs of each run, newest first; token only in the header", async () => {
    const result = await fetchWith(fixtures);
    expect(result.err).toEqual([]);
    expect(result.code).toBe(0);
    expect(result.calls).toEqual([
      "POST /graphql",
      "POST /graphql",
      `GET ${ALL_RUNS}`,
      `GET ${RUNS}/501/attempts/1`,
      `GET ${RUNS}/501${JOBS}`,
      `GET ${RUNS}/500${JOBS}`,
    ]);
    for (const request of result.seen) {
      expect(request.url.origin).toBe("https://api.github.com");
      expect(request.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
      expect(request.redirect).toBe("manual");
    }
    const variables = { owner: "acme", name: "widgets" };
    const cursor = "Y3Vyc29yOnYyOpK5MjAyNi0xMS0wNFQwOTowMDowMFo=";
    expect(result.seen.slice(0, 2).map((s) => s.body)).toEqual([
      JSON.stringify({ query: PULLS_QUERY, variables: { ...variables, cursor: null } }),
      JSON.stringify({ query: PULLS_QUERY, variables: { ...variables, cursor } }),
    ]);
    expect(readFileSync(result.file, "utf8")).toBe(expectedText());
    expect(result.out).toEqual([
      "fetched 3 merged PRs and 2 workflow runs (3 attempts, jobs of 2 runs) of acme/widgets since 2026-11-01: snapshot.json",
      "reused 0 runs",
      "6 API calls",
    ]);
  });

  it("takes GH_TOKEN when GITHUB_TOKEN is unset and puts GraphQL at /api/graphql on GitHub Enterprise Server", async () => {
    const ghe = { apiUrl: "https://ghe.example/api/v3/" };
    const result = await fetchWith(fixtures, ghe, { GH_TOKEN: "gh-token" });
    expect(result.code).toBe(0);
    expect(result.seen.map((s) => s.url.href.split("?")[0])).toEqual([
      "https://ghe.example/api/graphql",
      "https://ghe.example/api/graphql",
      `https://ghe.example/api/v3${RUNS}`,
      `https://ghe.example/api/v3${RUNS}/501/attempts/1`,
      `https://ghe.example/api/v3${RUNS}/501/jobs`,
      `https://ghe.example/api/v3${RUNS}/500/jobs`,
    ]);
    expect(result.seen.every((s) => s.headers.get("authorization") === "Bearer gh-token")).toBe(
      true,
    );
  });

  it("splits a range above 1000 runs into single UTC days, newest first, following Link pages", async () => {
    const result = await fetchWith(daily(), { since: "2026-11-03" });
    expect(result.err).toEqual([]);
    expect(result.calls.slice(2)).toEqual([
      `GET ${RUNS}?created=>=2026-11-03T00:00:00Z&per_page=100`,
      `GET ${RUNS}?created=2026-11-05T00:00:00Z..2026-11-05T23:59:59Z&per_page=100`,
      `GET ${RUNS}?created=2026-11-05T00:00:00Z..2026-11-05T23:59:59Z&per_page=100&page=2`,
      `GET ${RUNS}?created=2026-11-04T00:00:00Z..2026-11-04T23:59:59Z&per_page=100`,
      `GET ${RUNS}?created=2026-11-03T00:00:00Z..2026-11-03T23:59:59Z&per_page=100`,
      `GET ${RUNS}/906${JOBS}`,
      `GET ${RUNS}/905${JOBS}`,
      `GET ${RUNS}/904${JOBS}`,
    ]);
    const snapshot = snapshotIn(result.file);
    expect(snapshot.runs.map((run) => run.id)).toEqual([904, 905, 906]);
    expect(snapshot.runs.map((run) => run.attempts[0]?.jobs)).toEqual([[], [], []]);
  });

  it("refuses a single day above 1000 runs, naming it; nothing written", async () => {
    const result = await fetchWith(
      daily((day) =>
        day === "2026-11-04" ? json({ total_count: 1001, workflow_runs: [] }) : undefined,
      ),
      { since: "2026-11-03" },
    );
    expect(result.code).toBe(1);
    expect(result.err).toEqual([
      "metrics fetch: 2026-11-04 has 1001 workflow runs; GitHub lists at most 1000 per query, so that day cannot be fetched completely",
    ]);
    expect(existsSync(result.file)).toBe(false);
  });
});

describe("metrics fetch: where the token may go", () => {
  it("refuses a redirect to another host before anything is sent there", async () => {
    const result = await fetchWith((request) =>
      request.call.endsWith(ALL_RUNS)
        ? new Response(null, { status: 302, headers: { location: "https://evil.example/runs" } })
        : fixtures(request),
    );
    expect(result.code).toBe(1);
    expect(result.err).toEqual([
      `metrics fetch: GET ${ALL_RUNS}: 302 redirect to another host (https://evil.example) refused; the token is only sent to the --api-url host`,
    ]);
    expect(result.seen.every((s) => s.url.origin === "https://api.github.com")).toBe(true);
    expect(existsSync(result.file)).toBe(false);
  });

  it("follows a redirect on the same host and counts it", async () => {
    const moved = "/repositories/1/actions/runs/501/attempts/1";
    const result = await fetchWith((request) => {
      if (request.call.endsWith(`${RUNS}/501/attempts/1`))
        return new Response(null, { status: 301, headers: { location: moved } });
      if (request.call === moved) return json(fixture("run-501-attempt-1.json"));
      return fixtures(request);
    });
    expect(result.code).toBe(0);
    expect(result.calls).toContain(`GET ${moved}`);
    expect(result.out.at(-1)).toBe("7 API calls");
  });

  it("refuses a next page on another host", async () => {
    const result = await fetchWith((request) =>
      request.call.endsWith(ALL_RUNS)
        ? json(fixture("runs-page-1.json"), 200, { link: '<https://evil.example/p2>; rel="next"' })
        : fixtures(request),
    );
    expect(result.code).toBe(1);
    expect(result.err[0]).toContain("next page on another host (https://evil.example) refused");
    expect(result.calls).toHaveLength(3);
  });

  it("never prints the token, even when the API echoes it", async () => {
    const result = await fetchWith(() => json({ message: `token ${TOKEN} is not valid` }, 401));
    expect(result.err).toEqual([
      "metrics fetch: POST /graphql: 401 token *** is not valid",
      "metrics fetch: the token needs read access to Pull requests, Actions and Contents (in a workflow: `permissions: { contents: read, pull-requests: read, actions: read }`)",
    ]);
  });

  it("takes GH_TOKEN when GITHUB_TOKEN is blank", async () => {
    const result = await fetchWith(fixtures, {}, { GITHUB_TOKEN: " ", GH_TOKEN: "gh-token" });
    expect(result.code).toBe(0);
    expect(result.seen[0]?.headers.get("authorization")).toBe("Bearer gh-token");
  });

  it.each([
    [{}, "metrics fetch: POST /graphql: 302 without a Location header"],
    [
      { location: "http://[bad" },
      "metrics fetch: POST /graphql: 302 the Location header is not a URL",
    ],
  ])("refuses a redirect it cannot follow: %o", async (headers, message) => {
    const result = await fetchWith(() => new Response(null, { status: 302, headers }));
    expect(result.err).toEqual([message]);
    expect(result.calls).toEqual(["POST /graphql"]);
  });

  it.each([
    ["no token", {}, { GITHUB_TOKEN: "" }, /GITHUB_TOKEN or GH_TOKEN/],
    [
      "plain http to another host",
      { apiUrl: "http://example.invalid" },
      { GITHUB_TOKEN: TOKEN },
      /plain http to example.invalid/,
    ],
    [
      "an impossible --since",
      { since: "2026-02-30" },
      { GITHUB_TOKEN: TOKEN },
      /--since "2026-02-30"/,
    ],
    [
      "a --since after today",
      { since: "2026-11-06" },
      { GITHUB_TOKEN: TOKEN },
      /--since 2026-11-06 is after today/,
    ],
    ["a --repo without owner", { repo: "widgets" }, { GITHUB_TOKEN: TOKEN }, /--repo "widgets"/],
    ["a --repo named ..", { repo: "acme/.." }, { GITHUB_TOKEN: TOKEN }, /--repo "acme\/\.\."/],
    [
      "blank token variables",
      {},
      { GITHUB_TOKEN: " ", GH_TOKEN: "\t" },
      /GITHUB_TOKEN or GH_TOKEN/,
    ],
  ])("sends nothing with %s", async (_name, options, env, message) => {
    const result = await fetchWith(fixtures, options, env);
    expect(result.code).toBe(1);
    expect(result.seen).toEqual([]);
    expect(result.err.join("\n")).toMatch(message);
  });

  it("names the call when the host does not answer, after three tries", async () => {
    const result = await fetchWith(() => {
      throw new TypeError("fetch failed", {
        cause: new Error("getaddrinfo ENOTFOUND api.github.com"),
      });
    });
    expect(result.err).toEqual([
      "metrics fetch: POST /graphql: no response: getaddrinfo ENOTFOUND api.github.com after 3 tries",
    ]);
    expect([result.calls.length, result.waits]).toEqual([3, [1000, 2000]]);
  });
});

describe("metrics fetch: rate limits", () => {
  it("stops at the first 403 without requests left: one request, no retry, the existing snapshot untouched", async () => {
    const reset = String(Date.parse("2026-11-05T13:00:00Z") / 1000);
    const dir = tempDir();
    const existing = join(dir, "kept.json");
    writeFileSync(existing, "old\n");
    const result = await fetchWith(
      () =>
        json({ message: "API rate limit exceeded" }, 403, {
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": reset,
        }),
      { out: existing },
    );
    expect(result.code).toBe(1);
    expect(result.calls).toEqual(["POST /graphql"]);
    expect(result.err).toEqual([
      "metrics fetch: POST /graphql: 403 rate limit reached after 1 API calls; it resets at 2026-11-05T13:00:00.000Z; not retried",
      `metrics fetch: nothing written: no part of the range was complete; ${existing} stays as it was; run the same command again after 2026-11-05T13:00:00.000Z`,
    ]);
    expect(readFileSync(existing, "utf8")).toBe("old\n");
  });

  it("treats a GraphQL RATE_LIMITED error as a rate limit", async () => {
    const result = await fetchWith(() =>
      json({ errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded" }] }),
    );
    expect(result.calls).toEqual(["POST /graphql"]);
    expect(result.err[0]).toBe(
      "metrics fetch: POST /graphql: 200 rate limit reached after 1 API calls; it resets at a time GitHub did not name; not retried",
    );
  });

  it("writes the complete days with a later since and says how to go on", async () => {
    const limit = (day: string) =>
      day === "2026-11-04"
        ? json({ message: "slow down" }, 429, { "retry-after": "60" })
        : undefined;
    const result = await fetchWith(daily(limit), { since: "2026-11-03" });
    expect(result.code).toBe(1);
    expect(result.calls.at(-1)).toBe(
      `GET ${RUNS}?created=2026-11-04T00:00:00Z..2026-11-04T23:59:59Z&per_page=100`,
    );
    expect(result.err).toEqual([
      `metrics fetch: GET ${RUNS}?created=2026-11-04T00:00:00Z..2026-11-04T23:59:59Z&per_page=100: 429 rate limit reached after 6 API calls; it resets at 2026-11-05T12:01:00.000Z; not retried`,
      "metrics fetch: wrote snapshot.json for 2026-11-05 to 2026-11-05 only (1 merged PRs and 2 workflow runs (2 attempts, jobs of 0 runs)); run the same command again after 2026-11-05T12:01:00.000Z for the range from 2026-11-03",
    ]);
    const snapshot = snapshotIn(result.file);
    expect(snapshot.since).toBe("2026-11-05");
    expect(snapshot.pulls.map((pull) => pull.number)).toEqual([12]);
    expect(snapshot.runs.map((run) => run.id)).toEqual([905, 906]);
  });

  it("stops asking for jobs at a rate limit, writes what it has and exits 0; the next fetch reuses it and asks only for the rest", async () => {
    const reset = String(Date.parse("2026-11-05T13:00:00Z") / 1000);
    const limited: Handler = (request) =>
      request.call.endsWith(`${RUNS}/500${JOBS}`)
        ? json({ message: "API rate limit exceeded" }, 403, {
            "x-ratelimit-remaining": "0",
            "x-ratelimit-reset": reset,
          })
        : fixtures(request);
    const out = join(tempDir(), "snapshot.json");
    const first = await fetchWith(limited, { out });
    expect(first.err).toEqual([]);
    expect(first.code).toBe(0);
    expect(first.out).toEqual([
      `fetched 3 merged PRs and 2 workflow runs (3 attempts, jobs of 1 runs) of acme/widgets since 2026-11-01: ${out}`,
      "reused 0 runs",
      "6 API calls",
      "rate limit reached: 1 runs without jobs; fetch again after 2026-11-05T13:00:00.000Z",
    ]);
    const jobsOf = (file: string) => snapshotIn(file).runs.map((run) => run.attempts[0]?.jobs);
    expect(jobsOf(out).map((jobs) => jobs === undefined)).toEqual([true, false]);
    const second = await fetchWith(fixtures, { out });
    expect(second.calls).toEqual([
      "POST /graphql",
      "POST /graphql",
      `GET ${ALL_RUNS}`,
      `GET ${RUNS}/500${JOBS}`,
    ]);
    expect(second.out.slice(1)).toEqual(["reused 1 runs", "4 API calls"]);
    expect(readFileSync(out, "utf8")).toBe(expectedText());
  });

  it("treats a 429 on the first jobs call alike: no further jobs calls, every run without jobs", async () => {
    const result = await fetchWith((request) =>
      request.call.endsWith(JOBS)
        ? json({ message: "slow down" }, 429, { "retry-after": "60" })
        : fixtures(request),
    );
    expect(result.code).toBe(0);
    expect(result.calls.at(-1)).toBe(`GET ${RUNS}/501${JOBS}`);
    expect(result.out.at(-1)).toBe(
      "rate limit reached: 2 runs without jobs; fetch again after 2026-11-05T12:01:00.000Z",
    );
  });
});

describe("metrics fetch: server errors and no answer", () => {
  const failing = { message: "Server Error" };

  /** `fixtures`, but `bad` answers each call that ends with `path` for its first `times` tries. */
  function failingAt(path: string, times: number, bad: () => Response): Handler {
    let tries = 0;
    return (request) => {
      if (!request.call.endsWith(path) || tries >= times) return fixtures(request);
      tries += 1;
      return bad();
    };
  }

  it("retries a 502 after an injected wait: answered on the retry, the snapshot is complete", async () => {
    const result = await fetchWith(failingAt(`${RUNS}/500${JOBS}`, 1, () => json(failing, 502)));
    expect([result.code, result.err]).toEqual([0, []]);
    expect(result.calls.slice(-2)).toEqual([`GET ${RUNS}/500${JOBS}`, `GET ${RUNS}/500${JOBS}`]);
    expect(result.waits).toEqual([1000]);
    expect(result.out.slice(1)).toEqual(["reused 0 runs", "7 API calls"]);
    expect(readFileSync(result.file, "utf8")).toBe(expectedText());
  });

  it("keeps a run whose jobs call fails on every try without jobs, goes on, exit 0; the next fetch fills it in", async () => {
    const result = await fetchWith(failingAt(`${RUNS}/501${JOBS}`, 3, () => json(failing, 502)));
    expect([result.code, result.err]).toEqual([0, []]);
    expect(result.calls.slice(-4)).toEqual([
      ...Array<string>(3).fill(`GET ${RUNS}/501${JOBS}`),
      `GET ${RUNS}/500${JOBS}`,
    ]);
    expect(result.waits).toEqual([1000, 2000]);
    expect(result.out).toEqual([
      "fetched 3 merged PRs and 2 workflow runs (3 attempts, jobs of 1 runs) of acme/widgets since 2026-11-01: snapshot.json",
      "reused 0 runs",
      "8 API calls",
      `metrics fetch: GET ${RUNS}/501${JOBS}: 502 Server Error after 3 tries; the run is kept without jobs`,
      "1 jobs calls failed: 1 runs without jobs; fetch again for their jobs",
    ]);
    const lacking = snapshotIn(result.file).runs.filter(
      (run) => run.attempts[0]?.jobs === undefined,
    );
    expect(lacking.map((run) => run.id)).toEqual([501]);
    const out = result.file;
    const next = await fetchWith(fixtures, { out });
    expect(next.calls.slice(3)).toEqual([`GET ${RUNS}/501/attempts/1`, `GET ${RUNS}/501${JOBS}`]);
    expect(readFileSync(out, "utf8")).toBe(expectedText());
  });

  it("keeps a run without jobs when its jobs call gets no answer on any try", async () => {
    const result = await fetchWith(
      failingAt(`${RUNS}/500${JOBS}`, 3, () => {
        throw new TypeError("fetch failed", { cause: new Error("other side closed") });
      }),
    );
    expect(result.code).toBe(0);
    expect(result.out.slice(-2)).toEqual([
      `metrics fetch: GET ${RUNS}/500${JOBS}: no response: other side closed after 3 tries; the run is kept without jobs`,
      "1 jobs calls failed: 1 runs without jobs; fetch again for their jobs",
    ]);
  });

  it("fails on a 502 on every try of the runs list: exit 1, nothing written", async () => {
    const result = await fetchWith(failingAt(ALL_RUNS, 3, () => json(failing, 502)));
    expect(result.code).toBe(1);
    expect(result.err).toEqual([`metrics fetch: GET ${ALL_RUNS}: 502 Server Error after 3 tries`]);
    expect(result.calls.slice(2)).toEqual(Array<string>(3).fill(`GET ${ALL_RUNS}`));
    expect(existsSync(result.file)).toBe(false);
  });

  it("fails on a 503 on every try of the pull request list: exit 1", async () => {
    const result = await fetchWith(failingAt("/graphql", 3, () => json(failing, 503)));
    expect(result.code).toBe(1);
    expect(result.err).toEqual(["metrics fetch: POST /graphql: 503 Server Error after 3 tries"]);
    expect(existsSync(result.file)).toBe(false);
  });

  it.each([401, 403, 404])(
    "fails on a %i on a jobs call as before: one try, no wait, nothing written",
    async (status) => {
      const message = { message: "Resource not accessible by integration" };
      const result = await fetchWith(
        failingAt(`${RUNS}/501${JOBS}`, 3, () => json(message, status)),
      );
      expect(result.code).toBe(1);
      expect(result.err[0]).toBe(
        `metrics fetch: GET ${RUNS}/501${JOBS}: ${String(status)} Resource not accessible by integration`,
      );
      expect(result.calls.filter((call) => call.endsWith(JOBS))).toEqual([
        `GET ${RUNS}/501${JOBS}`,
      ]);
      expect(result.waits).toEqual([]);
      expect(existsSync(result.file)).toBe(false);
    },
  );

  it("ends the jobs calls at a failing jobs call that started with the 10 retries spent: the rest keep no jobs, exit 0", async () => {
    const ids = [601, 602, 603, 604, 605, 606, 607];
    const result = await fetchWith((request) => {
      if (request.call.endsWith(ALL_RUNS)) {
        const runs = ids.map((id) => apiRun(id, "2026-11-02T09:00:00Z"));
        return json({ total_count: runs.length, workflow_runs: runs });
      }
      return request.call.endsWith(JOBS) ? json(failing, 502) : fixtures(request);
    });
    expect([result.code, result.err]).toEqual([0, []]);
    expect(result.waits).toHaveLength(10);
    const jobsCalls = result.calls.filter((call) => call.endsWith(JOBS));
    expect(jobsCalls).toHaveLength(5 * 3 + 1);
    expect(jobsCalls.at(-1)).toBe(`GET ${RUNS}/602${JOBS}`);
    expect(result.out.slice(-3)).toEqual([
      `metrics fetch: GET ${RUNS}/603${JOBS}: 502 Server Error after 3 tries; the run is kept without jobs`,
      `metrics fetch: GET ${RUNS}/602${JOBS}: 502 Server Error; the run is kept without jobs`,
      "6 jobs calls failed: 7 runs without jobs; fetch again for their jobs",
    ]);
  });

  it("counts every retry against --max-calls: the budget ends after the retry, the next jobs call unsent", async () => {
    const result = await fetchWith(
      failingAt(`${RUNS}/501${JOBS}`, 1, () => json(failing, 502)),
      {
        maxCalls: "6",
      },
    );
    expect(result.code).toBe(0);
    expect(result.calls.slice(-2)).toEqual([`GET ${RUNS}/501${JOBS}`, `GET ${RUNS}/501${JOBS}`]);
    expect(result.out.slice(-2)).toEqual([
      "6 API calls",
      "--max-calls 6 reached: 1 runs without jobs; fetch again for their jobs",
    ]);
  });

  it("stops a retry the budget does not cover: the jobs calls end there, unsent", async () => {
    const result = await fetchWith(
      failingAt(`${RUNS}/501${JOBS}`, 3, () => json(failing, 502)),
      {
        maxCalls: "5",
      },
    );
    expect(result.code).toBe(0);
    expect(result.calls.at(-1)).toBe(`GET ${RUNS}/501${JOBS}`);
    expect(result.waits).toEqual([]);
    expect(result.out.slice(-2)).toEqual([
      "5 API calls",
      "--max-calls 5 reached: 2 runs without jobs; fetch again for their jobs",
    ]);
  });
});

describe("metrics fetch: --max-calls", () => {
  it("stops the jobs calls before the call beyond the budget, unsent: exit 0, the snapshot without those jobs; the next fetch asks only for the rest", async () => {
    const out = join(tempDir(), "snapshot.json");
    const first = await fetchWith(fixtures, { out, maxCalls: "5" });
    expect(first.err).toEqual([]);
    expect(first.code).toBe(0);
    expect(first.calls.at(-1)).toBe(`GET ${RUNS}/501${JOBS}`);
    expect(first.out).toEqual([
      `fetched 3 merged PRs and 2 workflow runs (3 attempts, jobs of 1 runs) of acme/widgets since 2026-11-01: ${out}`,
      "reused 0 runs",
      "5 API calls",
      "--max-calls 5 reached: 1 runs without jobs; fetch again for their jobs",
    ]);
    const lacking = snapshotIn(out).runs.filter((run) => run.attempts[0]?.jobs === undefined);
    expect(lacking.map((run) => run.id)).toEqual([500]);
    const second = await fetchWith(fixtures, { out, maxCalls: "4" });
    expect(second.calls.at(-1)).toBe(`GET ${RUNS}/500${JOBS}`);
    expect(second.out.slice(1)).toEqual(["reused 1 runs", "4 API calls"]);
    expect(readFileSync(out, "utf8")).toBe(expectedText());
  });

  it("stops before an attempts call beyond the budget like a rate limit there: exit 1, nothing written", async () => {
    const result = await fetchWith(fixtures, { maxCalls: "3" });
    expect(result.code).toBe(1);
    expect(result.calls).toEqual(["POST /graphql", "POST /graphql", `GET ${ALL_RUNS}`]);
    expect(result.err).toEqual([
      `metrics fetch: --max-calls 3 reached before GET ${RUNS}/501/attempts/1; not sent`,
      "metrics fetch: nothing written: no part of the range was complete; snapshot.json stays as it was; run it with a higher --max-calls",
    ]);
    expect(existsSync(result.file)).toBe(false);
  });

  it("writes the complete days with a later since when the budget ends in the per-day listings; the same budget again stops at the same request", async () => {
    const out = join(tempDir(), "snapshot.json");
    const result = await fetchWith(daily(), { since: "2026-11-03", maxCalls: "5", out });
    expect(result.code).toBe(1);
    expect(result.calls).toHaveLength(5);
    expect(result.err).toEqual([
      `metrics fetch: --max-calls 5 reached before GET ${RUNS}?created=2026-11-04T00:00:00Z..2026-11-04T23:59:59Z&per_page=100; not sent`,
      `metrics fetch: wrote ${out} for 2026-11-05 to 2026-11-05 only (1 merged PRs and 2 workflow runs (2 attempts, jobs of 0 runs)); run it with a higher --max-calls for the range from 2026-11-03`,
    ]);
    expect(snapshotIn(out).since).toBe("2026-11-05");
    const again = await fetchWith(daily(), { since: "2026-11-03", maxCalls: "5", out });
    expect([again.code, again.calls, again.err]).toEqual([1, result.calls, result.err]);
  });

  it("counts a followed redirect: the hop beyond the budget is not sent", async () => {
    const moved = "/repositories/1/actions/runs/501/attempts/1";
    const result = await fetchWith(
      (request) =>
        request.call.endsWith(`${RUNS}/501/attempts/1`)
          ? new Response(null, { status: 301, headers: { location: moved } })
          : fixtures(request),
      { maxCalls: "4" },
    );
    expect(result.code).toBe(1);
    expect(result.calls.at(-1)).toBe(`GET ${RUNS}/501/attempts/1`);
    expect(result.err[0]).toBe(
      `metrics fetch: --max-calls 4 reached before GET ${moved}; not sent`,
    );
  });

  it("refuses a budget that is not a whole number from 1 on before any call", async () => {
    for (const value of ["0", "-1", "1.5", "abc", "", "1e3"]) {
      const result = await fetchWith(fixtures, { maxCalls: value });
      expect([result.code, result.calls, result.err]).toEqual([
        1,
        [],
        [
          `metrics fetch: --max-calls must be a whole number from 1 on, got ${JSON.stringify(value)}`,
        ],
      ]);
    }
  });
});

describe("metrics fetch: jobs and reuse", () => {
  /** A temp dir holding `snapshot.json` with `text`; its path. */
  function existing(text: string): string {
    const file = join(tempDir(), "snapshot.json");
    writeFileSync(file, text);
    return file;
  }

  /** The expected snapshot of the driver with this test's `fetchedAt`. */
  const expected = () => parseGithubSnapshot(JSON.parse(expectedText()));

  it("reuses every run finished with jobs in the snapshot at --out: no attempt or jobs call; the file stays the same", async () => {
    const out = existing(expectedText());
    const result = await fetchWith(fixtures, { out });
    expect(result.calls).toEqual(["POST /graphql", "POST /graphql", `GET ${ALL_RUNS}`]);
    expect(result.out).toEqual([
      `fetched 3 merged PRs and 2 workflow runs (3 attempts, jobs of 2 runs) of acme/widgets since 2026-11-01: ${out}`,
      "reused 2 runs",
      "3 API calls",
    ]);
    expect(readFileSync(out, "utf8")).toBe(expectedText());
  });

  it("fetches again a run without jobs there and one re-run since", async () => {
    const previous = expected();
    const [r500, r501] = previous.runs;
    if (r500 === undefined || r501 === undefined) throw new Error("fixture has two runs");
    const bare = r500.attempts.map(({ attempt, conclusion, startedAt }) => ({
      attempt,
      conclusion,
      startedAt,
    }));
    const runs = [
      { ...r500, attempts: bare },
      { ...r501, attempts: r501.attempts.slice(0, 1) },
    ];
    const out = existing(serializeGithubSnapshot({ ...previous, runs }));
    const result = await fetchWith(fixtures, { out });
    expect(result.calls.slice(3)).toEqual([
      `GET ${RUNS}/501/attempts/1`,
      `GET ${RUNS}/501${JOBS}`,
      `GET ${RUNS}/500${JOBS}`,
    ]);
    expect(result.out[1]).toBe("reused 0 runs");
    expect(readFileSync(out, "utf8")).toBe(expectedText());
  });

  it.each([
    ["text that is no JSON", "old\n", "is not a readable JSON file"],
    ["JSON that is no snapshot", "{}\n", "is not a valid snapshot"],
    ["a snapshot of another repository", "gadgets", "is of acme/gadgets"],
  ])("names %s at --out, reuses nothing and replaces it", async (_name, text, note) => {
    const other = serializeGithubSnapshot({ ...expected(), repo: "acme/gadgets" });
    const out = existing(text === "gadgets" ? other : text);
    const result = await fetchWith(fixtures, { out });
    expect(result.code).toBe(0);
    expect(result.out[1]).toBe(`reused 0 runs (${out} ${note})`);
    expect(readFileSync(out, "utf8")).toBe(expectedText());
  });

  it("follows the Link pages of a jobs listing", async () => {
    const listing = JSON.parse(fixture("run-501-jobs.json")) as { jobs: unknown[] };
    const result = await fetchWith((request) => {
      if (request.call.endsWith(`${RUNS}/501${JOBS}`)) {
        const next = new URL(request.url);
        next.searchParams.set("page", "2");
        return json({ total_count: 3, jobs: listing.jobs.slice(0, 2) }, 200, {
          link: `<${next.href}>; rel="next"`,
        });
      }
      if (request.call.endsWith(`${RUNS}/501${JOBS}&page=2`)) {
        return json({ total_count: 3, jobs: listing.jobs.slice(2) });
      }
      return fixtures(request);
    });
    expect(result.calls).toContain(`GET ${RUNS}/501${JOBS}&page=2`);
    expect(readFileSync(result.file, "utf8")).toBe(expectedText());
  });

  it("asks nothing for an unfinished run and keeps no jobs of a run whose listing has a job still running", async () => {
    const runsPage = JSON.parse(fixture("runs-page-1.json")) as {
      workflow_runs: Record<string, unknown>[];
    };
    const unfinished = runsPage.workflow_runs.map((run) =>
      run.id === 500 ? { ...run, status: "in_progress", conclusion: null } : run,
    );
    const running = JSON.parse(fixture("run-501-jobs.json")) as {
      jobs: Record<string, unknown>[];
    };
    const jobs = running.jobs.map((job, i) => (i === 0 ? { ...job, completed_at: null } : job));
    const result = await fetchWith((request) => {
      if (request.call.endsWith(ALL_RUNS)) return json({ ...runsPage, workflow_runs: unfinished });
      if (request.call.endsWith(`${RUNS}/501${JOBS}`)) return json({ ...running, jobs });
      return fixtures(request);
    });
    expect(result.calls.slice(3)).toEqual([`GET ${RUNS}/501/attempts/1`, `GET ${RUNS}/501${JOBS}`]);
    expect(result.out[0]).toContain("(3 attempts, jobs of 0 runs)");
    expect(snapshotIn(result.file).runs.map((run) => run.attempts[0]?.jobs)).toEqual([
      undefined,
      undefined,
    ]);
  });
});
