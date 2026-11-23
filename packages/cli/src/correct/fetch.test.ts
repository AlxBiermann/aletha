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
import { parseCorrectionSnapshot, serializeCorrectionSnapshot } from "@trellis/core";
import { afterEach, describe, expect, it } from "vitest";
import { runCorrectFetch } from "./fetch.ts";
import type { CorrectFetchContext, CorrectFetchOptions } from "./fetch.ts";
import type { FetchFn } from "../github/index.ts";

const API = resolve(import.meta.dirname, "../../../../fixtures/corrections/api");
const fixture = (name: string) => readFileSync(join(API, name), "utf8");
const TOKEN = "test-token-5b7c";
const NOW = "2026-11-23T12:00:00Z";
const ACCESS =
  "correct fetch: the token needs read access to Pull requests and Contents (in a workflow: `permissions: { contents: read, pull-requests: read }`)";

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "trellis-correct-fetch-")));
  temps.push(dir);
  return dir;
}

/** A GraphQL request the stub `fetch` received. */
interface Seen {
  readonly url: URL;
  readonly headers: Headers;
  readonly query: string;
  readonly variables: Record<string, unknown>;
}

type Handler = (request: Seen) => Response;

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers });

const isThreads = (query: string) => query.includes("reviewThreads(first: 100, after:");
const isReviews = (query: string) => query.includes("reviews(first: 100, after:");

/** The driver's API: two pull request pages and the second thread page of #8. */
const fixtures: Handler = ({ query, variables }) => {
  if (isThreads(query)) return json(fixture("threads-8-page-2.json"));
  if (variables.cursor === null) return json(fixture("graphql-page-1.json"));
  if (variables.cursor === "cGFnZS0y") return json(fixture("graphql-page-2.json"));
  return json({ errors: [{ message: "unexpected" }] });
};

/** Runs `correct fetch` with a stub `fetch` that records every request and answers with `handler`. */
async function fetchWith(
  handler: Handler,
  options: Partial<CorrectFetchOptions> = {},
  env: CorrectFetchContext["env"] = { GITHUB_TOKEN: TOKEN },
  dir = tempDir(),
) {
  const seen: Seen[] = [];
  const fetch: FetchFn = (url, init) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : "{}") as {
      query?: string;
      variables?: Record<string, unknown>;
    };
    const request = {
      url,
      headers: new Headers(init.headers),
      query: body.query ?? "",
      variables: body.variables ?? {},
    };
    seen.push(request);
    return Promise.resolve(handler(request));
  };
  const out: string[] = [];
  const err: string[] = [];
  const context: CorrectFetchContext = {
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
  const code = await runCorrectFetch(all, context);
  return { code, out, err, seen, file: join(dir, all.out) };
}

const snapshotIn = (file: string) =>
  parseCorrectionSnapshot(JSON.parse(readFileSync(file, "utf8")));

/** The driver's expected snapshot with this test's `fetchedAt`, as file text. */
function expectedText(): string {
  const expected = JSON.parse(fixture("expected-snapshot.json")) as object;
  return serializeCorrectionSnapshot(parseCorrectionSnapshot({ ...expected, fetchedAt: NOW }));
}

describe("correct fetch", () => {
  it("fetches the driver's pages into the expected snapshot with the token, in 3 calls", async () => {
    const result = await fetchWith(fixtures);
    expect(result.err).toEqual([]);
    expect(result.code).toBe(0);
    expect(result.out).toEqual([
      "fetched 3 pull requests (2 reviews, 4 review threads) of acme/widgets since 2026-11-01: snapshot.json",
      "3 API calls",
    ]);
    expect(readFileSync(result.file, "utf8")).toBe(expectedText());
    expect(result.seen.map((s) => s.variables)).toEqual([
      { owner: "acme", name: "widgets", cursor: null },
      { owner: "acme", name: "widgets", number: 8, cursor: "dGhyZWFkcy0z" },
      { owner: "acme", name: "widgets", cursor: "cGFnZS0y" },
    ]);
    for (const request of result.seen) {
      expect(request.url.href).toBe("https://api.github.com/graphql");
      expect(request.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
      expect(request.headers.get("user-agent")).toBe("trellis-correct-fetch");
      expect(request.query).not.toMatch(/\b(body\w*|title)\b/);
    }
  });

  it("asks for a second page of reviews by the pull request's own cursor", async () => {
    const review = (n: number, login: string) => ({
      url: `https://github.com/acme/widgets/pull/5#pullrequestreview-${String(n)}`,
      state: "CHANGES_REQUESTED",
      submittedAt: `2026-11-1${String(n)}T10:00:00Z`,
      author: { __typename: "User", login },
    });
    const page = (nodes: unknown[], endCursor: string | null) => ({
      pageInfo: { hasNextPage: endCursor !== null, endCursor },
      nodes,
    });
    const pull = {
      number: 5,
      url: "https://github.com/acme/widgets/pull/5",
      headRefName: "agent/5-x",
      state: "OPEN",
      createdAt: "2026-11-10T08:00:00Z",
      closedAt: null,
      mergedAt: null,
      updatedAt: "2026-11-20T08:00:00Z",
      author: { login: "dev" },
      reviews: page([review(1, "mona")], "r1"),
      reviewThreads: page([], null),
    };
    const result = await fetchWith(({ query }) => {
      if (isReviews(query)) {
        return json({
          data: { repository: { pullRequest: { reviews: page([review(2, "dev")], null) } } },
        });
      }
      const pullRequests = { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [pull] };
      return json({ data: { repository: { pullRequests } } });
    });
    expect(result.err).toEqual([]);
    expect(result.seen.map((s) => s.variables)).toEqual([
      { owner: "acme", name: "widgets", cursor: null },
      { owner: "acme", name: "widgets", number: 5, cursor: "r1" },
    ]);
    const reviews = snapshotIn(result.file).pulls[0]?.reviews;
    expect(reviews?.map((r) => [r.url.slice(-1), r.author])).toEqual([
      ["1", "human"],
      ["2", "pr-author"],
    ]);
  });

  it("refuses a redirect to another host; nothing is sent there or written", async () => {
    const result = await fetchWith(() =>
      json("", 307, { location: "https://elsewhere.example/graphql" }),
    );
    expect(result.code).toBe(1);
    expect(result.err).toEqual([
      "correct fetch: POST /graphql: 307 redirect to another host (https://elsewhere.example) refused; the token is only sent to the --api-url host",
    ]);
    expect(result.seen.map((s) => s.url.origin)).toEqual(["https://api.github.com"]);
    expect(existsSync(result.file)).toBe(false);
  });

  it("stops at a rate limit on the first call: one request, no retry, nothing written", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "snapshot.json"), "earlier\n");
    const reset = String(Date.parse("2026-11-23T13:00:00Z") / 1000);
    const headers = { "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset };
    const result = await fetchWith(
      () => json({ message: "API rate limit exceeded" }, 403, headers),
      {},
      { GITHUB_TOKEN: TOKEN },
      dir,
    );
    expect(result.code).toBe(1);
    expect(result.seen).toHaveLength(1);
    expect(result.err).toEqual([
      "correct fetch: POST /graphql: 403 rate limit reached after 1 API calls; it resets at 2026-11-23T13:00:00.000Z; not retried",
      "correct fetch: nothing written: no whole day was complete; snapshot.json stays as it was; run the same command again after 2026-11-23T13:00:00.000Z",
    ]);
    expect(readFileSync(result.file, "utf8")).toBe("earlier\n");
  });

  it("after a whole page, a rate limit writes only the complete days with a later since", async () => {
    const result = await fetchWith((request) =>
      request.variables.cursor === "cGFnZS0y"
        ? json({ message: "slow down" }, 429, { "retry-after": "60" })
        : fixtures(request),
    );
    expect(result.code).toBe(1);
    expect(result.seen).toHaveLength(3);
    expect(result.err).toEqual([
      "correct fetch: POST /graphql: 429 rate limit reached after 3 API calls; it resets at 2026-11-23T12:01:00.000Z; not retried",
      "correct fetch: wrote snapshot.json for pull requests updated from 2026-11-06 to 2026-11-23 only (2 pull requests (2 reviews, 4 review threads)); run the same command again after 2026-11-23T12:01:00.000Z for the range from 2026-11-01",
    ]);
    const snapshot = snapshotIn(result.file);
    expect(snapshot.since).toBe("2026-11-06");
    expect(snapshot.pulls.map((p) => p.number)).toEqual([8, 9]);
  });

  it("a GraphQL rate limit within the first page writes nothing", async () => {
    const result = await fetchWith((request) =>
      isThreads(request.query)
        ? json({ errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded" }] })
        : fixtures(request),
    );
    expect(result.code).toBe(1);
    expect(result.seen).toHaveLength(2);
    expect(result.err[1]).toMatch(/^correct fetch: nothing written: no whole day was complete;/);
    expect(existsSync(result.file)).toBe(false);
  });

  it("refuses without a token, and plain http to another host, before any request", async () => {
    const none = await fetchWith(fixtures, {}, {});
    expect(none.code).toBe(1);
    expect(none.seen).toEqual([]);
    expect(none.err).toEqual([
      "correct fetch: no token: set GITHUB_TOKEN or GH_TOKEN in the environment; this command never creates or looks one up",
      ACCESS,
    ]);
    const plain = await fetchWith(fixtures, { apiUrl: "http://example.invalid" });
    expect(plain.code).toBe(1);
    expect(plain.seen).toEqual([]);
    expect(plain.err).toEqual([
      "correct fetch: refusing to send a token over plain http to example.invalid; use https (plain http only on 127.0.0.1, localhost or [::1])",
    ]);
  });

  it("refuses an impossible or future --since and a bad --repo before any request", async () => {
    const cases: [Partial<CorrectFetchOptions>, string][] = [
      [
        { since: "2026-13-01" },
        'correct fetch: --since "2026-13-01" is not a real YYYY-MM-DD date',
      ],
      [{ since: "2026-11-24" }, "correct fetch: --since 2026-11-24 is after today (UTC)"],
      [{ repo: "acme/.." }, 'correct fetch: --repo "acme/.." is not <owner>/<name>'],
    ];
    for (const [options, message] of cases) {
      const result = await fetchWith(fixtures, options);
      expect(result.code).toBe(1);
      expect(result.seen).toEqual([]);
      expect(result.err).toEqual([message]);
    }
  });

  it("prints a 401 with the access needed and blanks an echoed token", async () => {
    const result = await fetchWith(
      () => json({ message: `Bad credentials for ${TOKEN}` }, 401),
      {},
      { GH_TOKEN: TOKEN },
    );
    expect(result.code).toBe(1);
    expect(result.seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(result.err).toEqual([
      "correct fetch: POST /graphql: 401 Bad credentials for ***",
      ACCESS,
    ]);
  });

  it("names the call and the key path of a response without the expected fields", async () => {
    const result = await fetchWith(() => json({ data: { repository: {} } }));
    expect(result.code).toBe(1);
    expect(result.err).toEqual([
      "correct fetch: POST /graphql: the response lacks the expected fields:",
      "  data.repository.pullRequests: required",
    ]);
  });

  it("sends GraphQL to /api/graphql of GitHub Enterprise Server", async () => {
    const result = await fetchWith(fixtures, { apiUrl: "https://ghe.example/api/v3" });
    expect(result.code).toBe(0);
    expect(new Set(result.seen.map((s) => s.url.href))).toEqual(
      new Set(["https://ghe.example/api/graphql"]),
    );
  });
});
