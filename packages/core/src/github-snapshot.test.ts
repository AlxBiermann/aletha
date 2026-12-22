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
  parseBranchProtection,
  parseBranchRules,
  parseDefaultBranch,
  parseJobsPage,
  parseGithubSnapshot,
  parsePullsPage,
  parseRunsPage,
  pullsEndBefore,
  reusableRun,
  serializeGithubSnapshot,
  withJobs,
} from "./index.ts";
import type { CollectedData } from "./github-snapshot.ts";
import type { GithubSnapshot, SnapshotJob } from "./index.ts";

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
  author: { login: "octo-agent" },
  mergedBy: null,
  reviews: { nodes: [] },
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
      review: { mergedBy: "unknown", approvals: [] },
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
        refused: true,
      },
    );
    expect(
      graphqlError({
        data: null,
        errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded" }],
      }),
    ).toMatchObject({ rateLimited: true });
    const timeout = { message: "Something went wrong while executing your query." };
    expect(graphqlError({ errors: [timeout] })).toMatchObject({ refused: false });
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

/** A job of the snapshot. */
const job = (name: string, startedAt: string, completedAt: string): SnapshotJob => ({
  name,
  startedAt,
  completedAt,
});

/** A job of the jobs listing of run 501. */
const apiJob = (
  attempt: number,
  name: string,
  started: string | null,
  completed: string | null,
) => ({
  id: 1,
  run_id: 501,
  run_attempt: attempt,
  name,
  status: completed === null ? "in_progress" : "completed",
  started_at: started,
  completed_at: completed,
  steps: [],
});

describe("jobs", () => {
  const base = snapshot();
  /** `base` with `jobs[i]` on attempt i + 1 of run 501. */
  const withAttemptJobs = (jobs: (SnapshotJob[] | undefined)[]) => ({
    ...base,
    runs: base.runs.map((r) =>
      r.id === 501 ? { ...r, attempts: r.attempts.map((a, i) => ({ ...a, jobs: jobs[i] })) } : r,
    ),
  });

  it("parses a snapshot written before jobs were fetched, and one with jobs on every attempt", () => {
    expect(base.runs[1]?.attempts[0]?.jobs).toBeUndefined();
    const later = withAttemptJobs([
      [job("gate", "2026-11-05T08:00:10Z", "2026-11-05T08:04:10Z")],
      [],
    ]);
    expect(parseGithubSnapshot(later).runs[1]?.attempts[1]?.jobs).toEqual([]);
  });

  it("parses approvals from before it was fetched who may write, and refuses a fact that is no boolean", () => {
    const withApproval = (facts: object) => ({
      ...base,
      pulls: base.pulls.map((item) => ({
        ...item,
        review: {
          mergedBy: "human",
          approvals: [
            { state: "APPROVED", submittedAt: "2026-11-01T08:00:00Z", kind: "diff", ...facts },
          ],
        },
      })),
    });
    const old = parseGithubSnapshot(withApproval({})).pulls[0]?.review?.approvals[0];
    expect([old?.mayWrite, old?.onMergedHead]).toEqual([undefined, undefined]);
    const facts = { mayWrite: false, onMergedHead: true };
    expect(parseGithubSnapshot(withApproval(facts)).pulls[0]?.review?.approvals[0]).toMatchObject(
      facts,
    );
    for (const key of ["mayWrite", "onMergedHead"]) {
      expect(() => parseGithubSnapshot(withApproval({ [key]: "yes" }))).toThrow(
        `pulls.0.review.approvals.0.${key}`,
      );
    }
  });

  it("refuses jobs on some attempts only, jobs on an unfinished attempt, a job time that is no timestamp and an unknown job key, by key path", () => {
    expect(() => parseGithubSnapshot(withAttemptJobs([[], undefined]))).toThrow(
      new GithubSnapshotError(["runs.1.attempts: must have jobs on every attempt or on none"]),
    );
    const running = { attempt: 1, conclusion: null, startedAt: null, jobs: [] };
    const unfinished = {
      ...base,
      runs: [{ ...run(600, "2026-11-04T08:00:00Z"), attempts: [running] }],
    };
    expect(() => parseGithubSnapshot(unfinished)).toThrow(
      "runs.0.attempts: must not have jobs while an attempt is unfinished (conclusion null)",
    );
    const late = withAttemptJobs([[job("gate", "2026-11-05T08:00:10Z", "soon")], []]);
    expect(() => parseGithubSnapshot(late)).toThrow(
      new GithubSnapshotError(["runs.1.attempts.0.jobs.0.completedAt: Invalid ISO datetime"]),
    );
    const runner = { ...job("gate", "2026-11-05T08:00:10Z", "2026-11-05T08:01:10Z"), runner: "x" };
    expect(() => parseGithubSnapshot(withAttemptJobs([[runner], []]))).toThrow(
      "runs.1.attempts.0.jobs.0.runner: unknown key",
    );
  });

  it("writes jobs by start, then completion, then name, and an attempt without jobs as before", () => {
    const data = withAttemptJobs([
      [
        job("lint", "2026-11-05T08:00:10Z", "2026-11-05T08:04:10Z"),
        job("gate", "2026-11-05T08:00:10Z", "2026-11-05T08:04:10Z"),
        job("build", "2026-11-05T08:00:10Z", "2026-11-05T08:01:10Z"),
        job("late", "2026-11-05T08:00:20Z", "2026-11-05T08:00:30Z"),
      ],
      [],
    ]);
    const written = parseGithubSnapshot(JSON.parse(serializeGithubSnapshot(data)));
    const names = written.runs[1]?.attempts[0]?.jobs?.map(({ name }) => name);
    expect(names).toEqual(["build", "gate", "lint", "late"]);
    expect(serializeGithubSnapshot(base)).not.toContain('"jobs"');
  });

  it("maps a jobs page; steps and the rest are dropped", () => {
    const jobs = [apiJob(2, "gate", "2026-11-05T08:30:05Z", null), apiJob(1, "gate", null, null)];
    expect(parseJobsPage({ total_count: 2, jobs })).toEqual([
      { attempt: 2, name: "gate", startedAt: "2026-11-05T08:30:05Z", completedAt: null },
      { attempt: 1, name: "gate", startedAt: null, completedAt: null },
    ]);
    expect(() => parseJobsPage({ total_count: 1, jobs: [{ name: "gate" }] })).toThrow(
      new GithubResponseError([
        "jobs.0.run_attempt: required",
        "jobs.0.started_at: required",
        "jobs.0.completed_at: required",
      ]),
    );
  });

  it("puts the jobs of a final listing on their attempts, [] on one without; a listing that is not final adds none at all", () => {
    const r = run(501, "2026-11-05T08:00:00Z", "failure", "success");
    const listed = (jobs: unknown[]) =>
      withJobs(r, parseJobsPage({ total_count: jobs.length, jobs }));
    expect(
      listed([apiJob(2, "gate", "2026-11-05T08:30:05Z", "2026-11-05T08:36:05Z")]).attempts.map(
        (a) => a.jobs,
      ),
    ).toEqual([[], [job("gate", "2026-11-05T08:30:05Z", "2026-11-05T08:36:05Z")]]);
    expect(listed([apiJob(2, "gate", "2026-11-05T08:30:05Z", null)])).toBe(r);
    expect(listed([apiJob(3, "gate", "2026-11-05T09:00:05Z", "2026-11-05T09:01:05Z")])).toBe(r);
    const running = { ...r, attempts: [{ attempt: 1, conclusion: null, startedAt: null }] };
    expect(withJobs(running, [])).toBe(running);
  });

  it("keeps a job listed again under a later attempt with the same name, start and end once, at its first attempt", () => {
    const r = run(501, "2026-11-05T08:00:00Z", "failure", "success");
    const lint = ["2026-11-05T08:00:10Z", "2026-11-05T08:01:10Z"] as const;
    const jobs = [
      apiJob(2, "lint", ...lint),
      apiJob(2, "test", "2026-11-05T08:30:05Z", "2026-11-05T08:36:05Z"),
      apiJob(1, "lint", ...lint),
      apiJob(1, "test", "2026-11-05T08:00:10Z", "2026-11-05T08:04:10Z"),
    ];
    const names = withJobs(r, parseJobsPage({ total_count: 4, jobs })).attempts.map((a) =>
      a.jobs?.map(({ name }) => name),
    );
    expect(names).toEqual([["lint", "test"], ["test"]]);
  });

  it("reuses a run only when it finished with jobs at the attempt the listing names", () => {
    const r = run(501, "2026-11-05T08:00:00Z");
    const listed = (attempt: number, conclusion: string | null) => ({
      id: r.id,
      workflow: r.workflow,
      event: r.event,
      headSha: r.headSha,
      headBranch: r.headBranch,
      createdAt: r.createdAt,
      latest: { attempt, conclusion, startedAt: "2026-11-05T08:30:00Z" },
    });
    const gate = job("gate", "2026-11-05T08:30:05Z", "2026-11-05T08:36:05Z");
    const previous = parseGithubSnapshot(withAttemptJobs([[], [gate]])).runs[1];
    expect(reusableRun(previous, listed(2, "success"))?.attempts).toEqual(previous?.attempts);
    expect(reusableRun(previous, listed(3, null))).toBeNull();
    expect(reusableRun(previous, listed(3, "success"))).toBeNull();
    expect(reusableRun(base.runs[1], listed(2, "success"))).toBeNull();
    expect(reusableRun(undefined, listed(1, "success"))).toBeNull();
  });
});

describe("the required checks of the default branch", () => {
  const delos = { context: "Delos", integrationId: 90210, source: "ruleset" } as const;
  const docs = { context: "docs", integrationId: null, source: "branch protection" } as const;
  const BOTH = ["ruleset", "branch protection"] as const;

  it("parses a snapshot from before the required checks were fetched, one that holds them, and tells unknown from none", () => {
    const old = snapshot();
    expect(old.requiredChecks).toBeUndefined();
    for (const requiredChecks of [
      { branch: "main", checks: [delos, docs], unread: [] },
      { branch: "main", checks: [], unread: [] },
      { branch: "main", checks: [], unread: ["branch protection"] },
      { branch: null, checks: [], unread: [...BOTH] },
    ]) {
      expect(parseGithubSnapshot({ ...old, requiredChecks }).requiredChecks).toEqual(
        requiredChecks,
      );
    }
  });

  it("refuses required checks with an unknown key or source, and a missing branch that hides none unread", () => {
    const at = (requiredChecks: unknown) => issuesOf({ ...snapshot(), requiredChecks });
    const main = { branch: "main", checks: [], unread: [] };
    expect(at({ ...main, checks: [{ ...delos, app: "delos" }] })).toEqual([
      "requiredChecks.checks.0.app: unknown key",
    ]);
    expect(at({ ...main, unread: ["workflow"] })[0]).toMatch(/^requiredChecks\.unread\.0: /);
    expect(at({ ...main, branch: null })).toEqual([
      "requiredChecks: must name both sources as unread and hold no checks while `branch` is null",
    ]);
  });

  it("writes the required checks sorted, each once per source and app", () => {
    const { requiredChecks } = buildGithubSnapshot({
      ...snapshot(),
      requiredChecks: {
        branch: "main",
        checks: [docs, delos, { ...delos, integrationId: null }, delos],
        unread: [],
      },
    });
    expect(requiredChecks?.checks).toEqual([delos, { ...delos, integrationId: null }, docs]);
  });

  it("maps the rules of a branch: required checks and workflows, no other rule", () => {
    const rule = (contexts: unknown[]) => ({
      type: "required_status_checks",
      parameters: { required_status_checks: contexts },
    });
    expect(parseDefaultBranch({ default_branch: "trunk", id: 1 })).toBe("trunk");
    expect(
      parseBranchRules([
        { type: "deletion" },
        rule([{ context: "Delos", integration_id: 90210 }, { context: "lint" }]),
        { type: "workflows", parameters: { workflows: [{ path: ".github/workflows/x.yml" }] } },
      ]),
    ).toEqual([
      delos,
      { context: "lint", integrationId: null, source: "ruleset" },
      { context: ".github/workflows/x.yml", integrationId: null, source: "ruleset" },
    ]);
    expect(() => parseBranchRules([{ type: "required_status_checks" }])).toThrow(
      GithubResponseError,
    );
  });

  it("maps the required checks of classic protection: any app is null, protection left out is unknown", () => {
    const branch = (required: unknown) => ({ protection: { required_status_checks: required } });
    expect(
      parseBranchProtection(
        branch({
          contexts: ["docs", "gate"],
          checks: [
            { context: "docs", app_id: -1 },
            { context: "gate", app_id: 15368 },
          ],
        }),
      ),
    ).toEqual([docs, { context: "gate", integrationId: 15368, source: "branch protection" }]);
    expect(parseBranchProtection(branch({ contexts: ["docs"] }))).toEqual([docs]);
    expect(parseBranchProtection({ protection: { enabled: false } })).toEqual([]);
    expect(parseBranchProtection({ name: "main", protected: true })).toBeNull();
  });
});
