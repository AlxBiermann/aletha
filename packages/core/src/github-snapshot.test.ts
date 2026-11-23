import { describe, expect, it } from "vitest";
import {
  GithubResponseError,
  GithubSnapshotError,
  buildGithubSnapshot,
  checkApiUrl,
  daysBack,
  graphqlError,
  graphqlUrl,
  nextLink,
  parseAttempt,
  parseGithubSnapshot,
  parsePullsPage,
  parseRunsPage,
  pullsEndBefore,
  serializeGithubSnapshot,
} from "./index.ts";
import type { CollectedData } from "./github-snapshot.ts";
import type { GithubSnapshot } from "./index.ts";

const sha = (digit: string) => digit.repeat(40);

/** A merged PR of the snapshot. */
const pull = (number: number, mergedAt: string, firstCommitAt: string | null = null) => ({
  number,
  headRefName: `agent/${String(number)}-x`,
  headSha: sha("1"),
  createdAt: "2026-11-01T08:00:00Z",
  mergedAt,
  mergeCommit: sha("c"),
  firstCommitAt,
});

/** A run of the snapshot with `conclusions` as its attempts 1 to n. */
const run = (id: number, createdAt: string, ...conclusions: string[]) => ({
  id,
  workflow: ".github/workflows/gate.yml",
  event: "pull_request",
  headSha: sha("2"),
  headBranch: "agent/12-x",
  createdAt,
  attempts: conclusions.map((conclusion, i) => ({
    attempt: i + 1,
    conclusion,
    startedAt: createdAt,
  })),
});

/** A valid snapshot: three PRs, two runs, one of them run twice. */
function snapshot(): GithubSnapshot {
  return parseGithubSnapshot({
    schema: 1,
    repo: "acme/widgets",
    since: "2026-11-01",
    fetchedAt: "2026-11-05T12:00:00Z",
    pulls: [
      pull(10, "2026-11-02T08:00:00Z"),
      pull(11, "2026-11-03T09:00:00Z", "2026-11-01T22:15:00Z"),
      pull(12, "2026-11-05T09:00:00Z"),
    ],
    runs: [
      run(500, "2026-11-03T09:00:05Z", "success"),
      run(501, "2026-11-05T08:00:00Z", "failure", "success"),
    ],
  });
}

/** A `PULLS_QUERY` response holding `nodes`, with `next` as its next cursor. */
const pullsResponse = (nodes: unknown[], next: string | null) => ({
  data: {
    repository: {
      pullRequests: { pageInfo: { hasNextPage: next !== null, endCursor: next }, nodes },
    },
  },
});

/** A PR node of `PULLS_QUERY`. */
const pullNode = (number: number, mergedAt: string, updatedAt: string, authored: string[]) => ({
  number,
  headRefName: `agent/${String(number)}-x`,
  headRefOid: sha("1"),
  createdAt: "2026-10-28T08:00:00Z",
  mergedAt,
  updatedAt,
  mergeCommit: { oid: sha("c") },
  commits: { nodes: authored.map((authoredDate) => ({ commit: { authoredDate } })) },
});

/** A run as `GET …/actions/runs` lists it, with fields the snapshot drops. */
const apiRun = (id: number, attempt: number, conclusion: string | null) => ({
  id,
  name: "gate",
  path: ".github/workflows/gate.yml",
  event: "push",
  head_branch: "",
  head_sha: sha("3"),
  created_at: "2026-11-05T08:00:00Z",
  run_attempt: attempt,
  conclusion,
  run_started_at: "2026-11-05T08:30:00Z",
  pull_requests: [],
  actor: { login: "octocat" },
});

/** The issues `parseGithubSnapshot` reports for `input`. */
function issuesOf(input: unknown): readonly string[] {
  try {
    parseGithubSnapshot(input);
  } catch (error) {
    if (error instanceof GithubSnapshotError) return error.issues;
    throw error;
  }
  throw new Error("expected a GithubSnapshotError");
}

describe("parseGithubSnapshot", () => {
  it("accepts the driver's expected snapshot", () => {
    expect(snapshot().runs[1]?.attempts.map((a) => a.conclusion)).toEqual(["failure", "success"]);
  });

  it("names the key path of a mergeCommit that is not 40 hex characters", () => {
    const base = snapshot();
    const pulls = base.pulls.map((pull) =>
      pull.number === 11 ? { ...pull, mergeCommit: "c11c11c" } : pull,
    );
    expect(issuesOf({ ...base, pulls })).toEqual([
      "pulls.1.mergeCommit: must be a commit SHA of 40 lowercase hex digits",
    ]);
  });

  it("names a missing attempts list", () => {
    const base = snapshot();
    const runs = base.runs.map((run) =>
      run.id === 500
        ? Object.fromEntries(Object.entries(run).filter(([key]) => key !== "attempts"))
        : run,
    );
    expect(issuesOf({ ...base, runs })).toEqual(["runs.0.attempts: required"]);
  });

  it("names an unknown key by its own path", () => {
    const base = snapshot();
    const pulls = base.pulls.map((pull) =>
      pull.number === 10 ? { ...pull, author: "octocat" } : pull,
    );
    expect(issuesOf({ ...base, pulls })).toEqual(["pulls.0.author: unknown key"]);
  });

  it("refuses another schema version, unsorted PRs, a duplicate run and a gap in attempts", () => {
    const base = snapshot();
    const runs = base.runs.map((run) =>
      run.id === 501 ? { ...run, attempts: run.attempts.slice(1) } : run,
    );
    const input = {
      ...base,
      schema: 2,
      pulls: [...base.pulls].reverse(),
      runs: [...runs, ...runs.slice(1)],
    };
    expect(issuesOf(input)).toEqual([
      "schema: Invalid input: expected 1",
      "pulls: must be sorted by number, each once",
      "runs.1.attempts: must hold attempts 1 to n, in order",
      "runs.2.attempts: must hold attempts 1 to n, in order",
      "runs: must be sorted by id, each once",
    ]);
  });
});

describe("serializeGithubSnapshot and buildGithubSnapshot", () => {
  it("writes keys in schema order and sorts PRs, runs and attempts, so equal data is equal text", () => {
    const sorted = snapshot();
    const shuffled: CollectedData = {
      fetchedAt: sorted.fetchedAt,
      since: sorted.since,
      repo: sorted.repo,
      pulls: [...sorted.pulls]
        .reverse()
        .map((pull) => ({ ...pull, updatedAt: "2026-11-06T00:00:00Z" })),
      runs: [...sorted.runs]
        .reverse()
        .map((run) => ({ ...run, attempts: [...run.attempts].reverse() })),
    };
    const text = serializeGithubSnapshot(shuffled);
    expect(text).toBe(serializeGithubSnapshot(sorted));
    expect(text).not.toContain("updatedAt");
    expect(text.split("\n").slice(0, 5)).toEqual([
      "{",
      '  "schema": 1,',
      '  "repo": "acme/widgets",',
      '  "since": "2026-11-01",',
      '  "fetchedAt": "2026-11-05T12:00:00Z",',
    ]);
  });

  it("keeps the PRs merged and the runs created from since on, each once", () => {
    const full = snapshot();
    const built = buildGithubSnapshot({
      ...full,
      since: "2026-11-03",
      pulls: [...full.pulls, ...full.pulls],
      runs: [...full.runs, ...full.runs],
    });
    expect(built.pulls.map((pull) => pull.number)).toEqual([11, 12]);
    expect(built.runs.map((run) => run.id)).toEqual([500, 501]);
    const later = buildGithubSnapshot({ ...full, since: "2026-11-04" });
    expect(later.pulls.map((pull) => pull.number)).toEqual([12]);
    expect(later.runs.map((run) => run.id)).toEqual([501]);
  });

  it("refuses collected data that breaks the schema", () => {
    const full = snapshot();
    const broken: CollectedData = {
      ...full,
      runs: full.runs.map((run) => ({ ...run, attempts: [] })),
    };
    expect(() => buildGithubSnapshot(broken)).toThrow(GithubSnapshotError);
  });
});

describe("the API mapping", () => {
  it("maps GraphQL pages; a page whose last PR was updated before since ends the paging", () => {
    const first = parsePullsPage(
      pullsResponse(
        [pullNode(12, "2026-11-05T09:00:00Z", "2026-11-06T10:00:00Z", ["2026-11-04T15:30:00Z"])],
        "c1",
      ),
    );
    const second = parsePullsPage(
      pullsResponse(
        [
          pullNode(10, "2026-11-02T08:00:00Z", "2026-11-02T08:00:00Z", []),
          pullNode(9, "2026-10-30T08:00:00Z", "2026-10-31T09:00:00Z", []),
        ],
        "c2",
      ),
    );
    expect(first.pulls[0]).toEqual({
      ...pull(12, "2026-11-05T09:00:00Z", "2026-11-04T15:30:00Z"),
      createdAt: "2026-10-28T08:00:00Z",
      updatedAt: "2026-11-06T10:00:00Z",
    });
    expect(first.next).toBe("c1");
    expect(pullsEndBefore(first, "2026-11-01")).toBe(false);
    expect(pullsEndBefore(second, "2026-11-01")).toBe(true);
    expect(second.pulls[0]).toMatchObject({ number: 10, firstCommitAt: null });
    expect(parsePullsPage(pullsResponse([], null))).toEqual({ pulls: [], next: null });
    expect(pullsEndBefore({ pulls: [], next: "x" }, "2026-11-01")).toBe(true);
  });

  it("maps a runs page with its latest attempt, and an attempt of its own; logins are dropped", () => {
    const page = parseRunsPage({ total_count: 2, workflow_runs: [apiRun(501, 2, "success")] });
    expect(page).toEqual({
      totalCount: 2,
      runs: [
        {
          id: 501,
          workflow: ".github/workflows/gate.yml",
          event: "push",
          headSha: sha("3"),
          headBranch: null,
          createdAt: "2026-11-05T08:00:00Z",
          latest: { attempt: 2, conclusion: "success", startedAt: "2026-11-05T08:30:00Z" },
        },
      ],
    });
    expect(parseAttempt(apiRun(501, 1, null))).toEqual({
      attempt: 1,
      conclusion: null,
      startedAt: "2026-11-05T08:30:00Z",
    });
  });

  it("names the fields a response lacks", () => {
    expect(() => parseRunsPage({ total_count: 2 })).toThrow(
      expect.objectContaining({ issues: ["workflow_runs: required"] }),
    );
    expect(() => parseRunsPage({ total_count: 2 })).toThrow(GithubResponseError);
  });

  it("finds GraphQL errors and its rate limit", () => {
    expect(graphqlError(pullsResponse([], null))).toBeNull();
    expect(graphqlError({ errors: [{ type: "NOT_FOUND", message: "Could not resolve" }] })).toEqual(
      {
        message: "Could not resolve",
        rateLimited: false,
      },
    );
    expect(
      graphqlError({
        data: null,
        errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded" }],
      }),
    ).toMatchObject({ rateLimited: true });
  });
});

describe("URLs", () => {
  it("allows https and plain http on loopback only", () => {
    expect(checkApiUrl("https://api.github.com/")).toEqual({ base: "https://api.github.com" });
    expect(checkApiUrl("https://ghe.example/api/v3")).toEqual({
      base: "https://ghe.example/api/v3",
    });
    for (const local of ["http://127.0.0.1:8080", "http://localhost:1", "http://[::1]:2"]) {
      expect(checkApiUrl(local), local).toHaveProperty("base");
    }
    expect(checkApiUrl("http://example.invalid")).toEqual({
      problem:
        "refusing to send a token over plain http to example.invalid; use https (plain http only on 127.0.0.1, localhost or [::1])",
    });
    expect(checkApiUrl("http://127.0.0.1.example.invalid")).toHaveProperty("problem");
    expect(checkApiUrl("ftp://api.github.com")).toHaveProperty("problem");
    expect(checkApiUrl("https://user:pw@api.github.com")).toHaveProperty("problem");
    expect(checkApiUrl("https://api.github.com/?x=1")).toHaveProperty("problem");
    expect(checkApiUrl("api.github.com")).toHaveProperty("problem");
  });

  it("puts GraphQL beside the REST base, also on GitHub Enterprise Server", () => {
    expect(graphqlUrl("https://api.github.com")).toBe("https://api.github.com/graphql");
    expect(graphqlUrl("https://ghe.example/api/v3")).toBe("https://ghe.example/api/graphql");
  });

  it("reads the next page of a Link header", () => {
    const link =
      '<https://api.github.com/repositories/1/actions/runs?page=2>; rel="next", <https://api.github.com/repositories/1/actions/runs?page=4>; rel="last"';
    expect(nextLink(link)).toBe("https://api.github.com/repositories/1/actions/runs?page=2");
    expect(nextLink('<https://x/?page=4>; rel="last"')).toBeNull();
    expect(nextLink(null)).toBeNull();
  });

  it("counts UTC days back from today to since", () => {
    expect(daysBack("2026-10-30", "2026-11-02")).toEqual([
      "2026-11-02",
      "2026-11-01",
      "2026-10-31",
      "2026-10-30",
    ]);
    expect(daysBack("2026-11-03", "2026-11-02")).toEqual([]);
  });
});
