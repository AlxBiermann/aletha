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
import { PULLS_QUERY, parseGithubSnapshot, serializeGithubSnapshot } from "@trellis/core";
import { afterEach, describe, expect, it } from "vitest";
import { runFetch } from "./fetch.ts";
import type { FetchContext, FetchOptions } from "./fetch.ts";
import type { FetchFn } from "./github-api.ts";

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
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "trellis-fetch-")));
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

/** The driver's API: two GraphQL pages, one runs page, one earlier attempt; 404 otherwise. */
const fixtures: Handler = ({ method, url, call, body }) => {
  if (method === "POST" && url.pathname.endsWith("/graphql")) {
    const first = (body ?? "").includes('"cursor":null');
    return json(fixture(first ? "graphql-page-1.json" : "graphql-page-2.json"));
  }
  if (call.endsWith(ALL_RUNS)) return json(fixture("runs-page-1.json"));
  if (call.endsWith(`${RUNS}/501/attempts/1`)) return json(fixture("run-501-attempt-1.json"));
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
  const context: FetchContext = {
    cwd: dir,
    env,
    fetch,
    now: () => new Date(NOW),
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
  return { code, out, err, seen, dir, file, calls: seen.map((s) => `${s.method} ${s.call}`) };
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
  it("pages PRs until a page ends before --since, lists runs, fetches earlier attempts; token only in the header", async () => {
    const result = await fetchWith(fixtures);
    expect(result.err).toEqual([]);
    expect(result.code).toBe(0);
    expect(result.calls).toEqual([
      "POST /graphql",
      "POST /graphql",
      `GET ${ALL_RUNS}`,
      `GET ${RUNS}/501/attempts/1`,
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
      "fetched 3 merged PRs and 2 workflow runs (3 attempts) of acme/widgets since 2026-11-01: snapshot.json",
      "4 API calls",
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
    ]);
    const snapshot = snapshotIn(result.file);
    expect(snapshot.runs.map((run) => run.id)).toEqual([904, 905, 906]);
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
    expect(result.calls.at(-1)).toBe(`GET ${moved}`);
    expect(result.out.at(-1)).toBe("5 API calls");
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

  it("names the call when the host does not answer", async () => {
    const result = await fetchWith(() => {
      throw new TypeError("fetch failed", {
        cause: new Error("getaddrinfo ENOTFOUND api.github.com"),
      });
    });
    expect(result.err).toEqual([
      "metrics fetch: POST /graphql: no response: getaddrinfo ENOTFOUND api.github.com",
    ]);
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
      "metrics fetch: wrote snapshot.json for 2026-11-05 to 2026-11-05 only (1 merged PRs and 2 workflow runs (2 attempts)); run the same command again after 2026-11-05T12:01:00.000Z for the range from 2026-11-03",
    ]);
    const snapshot = snapshotIn(result.file);
    expect(snapshot.since).toBe("2026-11-05");
    expect(snapshot.pulls.map((pull) => pull.number)).toEqual([12]);
    expect(snapshot.runs.map((run) => run.id)).toEqual([905, 906]);
  });
});
