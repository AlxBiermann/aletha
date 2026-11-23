import { describe, expect, it } from "vitest";
import { authorKind } from "./correction-github-api.ts";
import {
  CORRECTION_PULLS_QUERY,
  CORRECTION_REVIEWS_QUERY,
  CORRECTION_THREADS_QUERY,
  CorrectionSnapshotError,
  GithubResponseError,
  buildCorrectionSnapshot,
  completeFrom,
  newCorrections,
  pageEndsBefore,
  parseCorrectionPullsPage,
  parseCorrectionSnapshot,
  parseReviewsPage,
  parseThreadsPage,
  serializeCorrectionSnapshot,
  snapshotCorrections,
} from "./index.ts";
import type { CollectedPull, CorrectionSnapshot } from "./index.ts";

const PULL = "https://github.com/acme/widgets/pull";
const FETCHED_AT = "2026-11-23T12:00:00Z";

/** A reviews, threads or pull requests connection as GitHub sends it. */
const connection = (nodes: unknown[], endCursor: string | null = null) => ({
  pageInfo: { hasNextPage: endCursor !== null, endCursor },
  nodes,
});

const actor = (__typename: string, login: string) => ({ __typename, login });

const apiReview = (id: number, state: string, submittedAt: string, author: unknown) => ({
  url: `${PULL}/8#pullrequestreview-${String(id)}`,
  state,
  submittedAt,
  author,
});

function apiThread(id: number, at: string, path: string, line: number | null, author: unknown) {
  const url = `${PULL}/8#discussion_r${String(id)}`;
  return { comments: { nodes: [{ url, createdAt: at, path, line, state: "SUBMITTED", author }] } };
}

/** A pull request node as GitHub sends it: open, without reviews or threads unless `more` says. */
const apiPull = (number: number, login: string, more: Record<string, unknown>) => ({
  number,
  url: `${PULL}/${String(number)}`,
  headRefName: `agent/${String(number)}-x`,
  state: "OPEN",
  createdAt: "2026-11-04T09:00:00Z",
  closedAt: null,
  mergedAt: null,
  updatedAt: "2026-11-05T10:00:00Z",
  author: { login },
  reviews: connection([]),
  reviewThreads: connection([]),
  ...more,
});

const pullsPage = (nodes: unknown[], endCursor: string | null) => ({
  data: { repository: { pullRequests: connection(nodes, endCursor) } },
});

/** The driver's first page: #8 open with reviews and threads, #9 merged, #7 closed. */
function firstPage() {
  const reviews = connection([
    apiReview(3002, "APPROVED", "2026-11-19T11:30:00Z", actor("Bot", "github-actions")),
    apiReview(3001, "CHANGES_REQUESTED", "2026-11-19T10:00:00Z", actor("User", "monalisa")),
  ]);
  const reviewThreads = connection(
    [
      apiThread(4001, "2026-11-19T09:58:00Z", "src/app.ts", 12, actor("User", "monalisa")),
      apiThread(4002, "2026-11-19T09:40:00Z", "src/app.ts", null, actor("Bot", "copilot")),
      apiThread(4003, "2026-11-19T12:00:00Z", "README.md", 3, actor("User", "octo-dev")),
    ],
    "t3",
  );
  const merged = "2026-11-12T15:55:00Z";
  return pullsPage(
    [
      apiPull(8, "octo-dev", { updatedAt: "2026-11-20T09:00:00Z", reviews, reviewThreads }),
      apiPull(9, "owner-probe", {
        state: "MERGED",
        headRefName: "smoke/probe",
        closedAt: merged,
        mergedAt: merged,
        updatedAt: "2026-11-12T16:00:00Z",
      }),
      apiPull(7, "agent-app", { state: "CLOSED", closedAt: "2026-11-05T10:00:00Z" }),
    ],
    "p2",
  );
}

/** A valid snapshot of the first page, as parsed JSON. */
function expected(): Record<string, unknown> {
  const pulls = parseCorrectionPullsPage(firstPage()).pulls.map((paged) => paged.pull);
  const data = { repo: "acme/widgets", since: "2026-11-01", fetchedAt: FETCHED_AT, pulls };
  return JSON.parse(serializeCorrectionSnapshot(data)) as Record<string, unknown>;
}

/** The issues `parseCorrectionSnapshot` reports for `input`. */
function issuesOf(input: unknown): readonly string[] {
  try {
    parseCorrectionSnapshot(input);
  } catch (error) {
    if (error instanceof CorrectionSnapshotError) return error.issues;
    throw error;
  }
  throw new Error("the snapshot parsed");
}

/** The expected snapshot with `change` applied to a deep copy. */
function changed(change: (snapshot: { pulls: Record<string, unknown>[] }) => void): unknown {
  const copy = structuredClone(expected()) as { pulls: Record<string, unknown>[] };
  change(copy);
  return copy;
}

/** A pull request as collected. */
const pull = (number: number, updatedAt: string, more: Partial<CollectedPull> = {}) => ({
  number,
  url: `https://github.com/acme/widgets/pull/${String(number)}`,
  headRefName: `agent/${String(number)}-x`,
  state: "open" as const,
  createdAt: "2026-11-01T08:00:00Z",
  closedAt: null,
  mergedAt: null,
  reviews: [],
  threads: [],
  updatedAt,
  ...more,
});

describe("parseCorrectionSnapshot", () => {
  it("accepts a snapshot of the first page", () => {
    const snapshot = parseCorrectionSnapshot(expected());
    expect(snapshot.pulls.map((p) => [p.number, p.state])).toEqual([
      [7, "closed"],
      [8, "open"],
      [9, "merged"],
    ]);
    expect(snapshot.pulls[1]?.threads.map((t) => t.author)).toEqual(["bot", "human", "pr-author"]);
  });

  it("refuses a login in place of an author kind, and a login key, by key path", () => {
    const input = changed(({ pulls }) => {
      const reviews = pulls[1]?.reviews as Record<string, unknown>[];
      reviews[0] = { ...reviews[0], author: "monalisa" };
      reviews[1] = { ...reviews[1], login: "github-actions" };
    });
    const issues = issuesOf(input);
    expect(issues).toContain("pulls.1.reviews.1.login: unknown key");
    expect(issues.some((line) => line.startsWith("pulls.1.reviews.0.author: "))).toBe(true);
  });

  it("refuses a body key: no text is stored", () => {
    const input = changed(({ pulls }) => {
      const threads = pulls[1]?.threads as Record<string, unknown>[];
      threads[0] = { ...threads[0], body: "nit: rename this" };
    });
    expect(issuesOf(input)).toEqual(["pulls.1.threads.0.body: unknown key"]);
  });

  it("refuses unsorted pulls, reviews and threads", () => {
    const input = changed(({ pulls }) => {
      pulls.reverse();
      (pulls[1]?.reviews as unknown[]).reverse();
      (pulls[1]?.threads as unknown[]).reverse();
    });
    expect(issuesOf(input)).toEqual([
      "pulls.1.reviews: must be sorted by submittedAt, then url, each once",
      "pulls.1.threads: must be sorted by createdAt, then url, each once",
      "pulls: must be sorted by number, each once",
    ]);
  });

  it("refuses a state that contradicts closedAt and mergedAt", () => {
    const input = changed(({ pulls }) => {
      if (pulls[0] !== undefined) pulls[0].state = "open";
      if (pulls[2] !== undefined) pulls[2].mergedAt = null;
    });
    const message =
      "must match closedAt and mergedAt: open has neither, closed only closedAt, merged has mergedAt";
    expect(issuesOf(input)).toEqual([`pulls.0.state: ${message}`, `pulls.2.state: ${message}`]);
  });

  it("refuses a missing key, a wrong schema, a bad date and a non-URL", () => {
    const input = changed(({ pulls }) => {
      delete pulls[0]?.headRefName;
      if (pulls[0] !== undefined) pulls[0].url = "pull/7";
    });
    const issues = issuesOf({ ...(input as object), schema: 2, since: "2026-11-31" });
    expect(issues).toContain("pulls.0.headRefName: required");
    expect(issues).toContain("since: must be a YYYY-MM-DD date");
    expect(issues.some((line) => line.startsWith("schema: "))).toBe(true);
    expect(issues.some((line) => line.startsWith("pulls.0.url: "))).toBe(true);
  });
});

describe("authorKind", () => {
  const user = (login: string) => ({ __typename: "User", login });

  it("decides unknown, bot, pr-author, human in that order", () => {
    expect(authorKind(null, "octo-dev")).toBe("unknown");
    expect(authorKind({ __typename: "Bot", login: "github-actions" }, "octo-dev")).toBe("bot");
    expect(authorKind(user("dependabot[bot]"), "octo-dev")).toBe("bot");
    expect(authorKind({ __typename: "Bot", login: "agent" }, "agent")).toBe("bot");
    expect(authorKind(user("Octo-Dev"), "octo-dev")).toBe("pr-author");
    expect(authorKind(user("monalisa"), "octo-dev")).toBe("human");
    expect(authorKind({ __typename: "Mannequin", login: "old" }, "octo-dev")).toBe("human");
    expect(authorKind(user("monalisa"), null)).toBe("human");
  });
});

describe("the queries", () => {
  const queries = [CORRECTION_PULLS_QUERY, CORRECTION_REVIEWS_QUERY, CORRECTION_THREADS_QUERY];

  it("request no comment, review or pull request text", () => {
    for (const query of queries) expect(query).not.toMatch(/\b(body\w*|title|description)\b/i);
  });

  it("ask for every state, newest update first, 50 a page, 100 reviews and threads each", () => {
    expect(CORRECTION_PULLS_QUERY).not.toMatch(/states:/);
    expect(CORRECTION_PULLS_QUERY).toContain(
      "pullRequests(orderBy: {field: UPDATED_AT, direction: DESC}, first: 50, after: $cursor)",
    );
    expect(CORRECTION_PULLS_QUERY).toContain("reviews(first: 100)");
    expect(CORRECTION_PULLS_QUERY).toContain("reviewThreads(first: 100)");
    expect(CORRECTION_PULLS_QUERY).toContain("comments(first: 1)");
    expect(CORRECTION_REVIEWS_QUERY).toContain("reviews(first: 100, after: $cursor)");
    expect(CORRECTION_THREADS_QUERY).toContain("reviewThreads(first: 100, after: $cursor)");
  });
});

/** The first page, to change in a test. */
const editablePage = () =>
  firstPage() as unknown as {
    data: { repository: { pullRequests: { nodes: Record<string, unknown>[] } } };
  };

describe("parseCorrectionPullsPage", () => {
  it("maps the first page with the cursors of the page and of #8's threads", () => {
    const page = parseCorrectionPullsPage(firstPage());
    expect(page.next).toBe("p2");
    expect(
      page.pulls.map((p) => [p.pull.number, p.author, p.reviewsAfter, p.threadsAfter]),
    ).toEqual([
      [8, "octo-dev", null, "t3"],
      [9, "owner-probe", null, null],
      [7, "agent-app", null, null],
    ]);
    expect(page.pulls[0]?.pull.reviews.map((r) => [r.state, r.author])).toEqual([
      ["APPROVED", "bot"],
      ["CHANGES_REQUESTED", "human"],
    ]);
  });

  it("leaves out pending reviews and threads and a thread without a comment; a deleted author is unknown", () => {
    const json = editablePage();
    const node = json.data.repository.pullRequests.nodes[0];
    if (node === undefined) throw new Error("no node");
    const url = "https://github.com/acme/widgets/pull/8#pullrequestreview-3009";
    node.reviews = connection([
      { url, state: "PENDING", submittedAt: null, author: { __typename: "User", login: "x" } },
      { url, state: "COMMENTED", submittedAt: "2026-11-19T13:00:00Z", author: null },
    ]);
    const draftUrl = `${PULL}/8#discussion_r4009`;
    const draft = { url: draftUrl, createdAt: "2026-11-19T14:00:00Z", path: "a.ts", line: 1 };
    const pending = { comments: { nodes: [{ ...draft, state: "PENDING", author: null }] } };
    const kept = apiThread(4010, "2026-11-19T15:00:00Z", "src/app.ts", 2, null);
    node.reviewThreads = connection([{ comments: { nodes: [] } }, pending, kept]);
    const pulled = parseCorrectionPullsPage(json).pulls[0]?.pull;
    expect(pulled?.reviews).toEqual([
      { url, state: "COMMENTED", submittedAt: "2026-11-19T13:00:00Z", author: "unknown" },
    ]);
    expect(pulled?.threads.map((thread) => [thread.url.slice(-4), thread.author])).toEqual([
      ["4010", "unknown"],
    ]);
  });

  it("names the key path of a response without the expected fields", () => {
    const json = editablePage();
    delete json.data.repository.pullRequests.nodes[1]?.reviews;
    expect(() => parseCorrectionPullsPage(json)).toThrow(GithubResponseError);
    try {
      parseCorrectionPullsPage(json);
    } catch (error) {
      expect((error as GithubResponseError).issues).toEqual([
        "data.repository.pullRequests.nodes.1.reviews: required",
      ]);
    }
  });

  it("ends before --since when the last pull was updated before it, or the page is empty", () => {
    const first = parseCorrectionPullsPage(firstPage());
    const old = apiPull(3, "old-dev", { updatedAt: "2026-10-20T11:05:00Z" });
    const second = parseCorrectionPullsPage(pullsPage([old], "p3"));
    expect(pageEndsBefore(first, "2026-11-01")).toBe(false);
    expect(pageEndsBefore(first, "2026-11-06")).toBe(true);
    expect(pageEndsBefore(second, "2026-11-01")).toBe(true);
    expect(pageEndsBefore({ pulls: [], next: "x" }, "2026-11-01")).toBe(true);
  });
});

describe("completeFrom", () => {
  it("is the day after the last update read, if not after today", () => {
    expect(completeFrom("2026-11-05T10:00:00Z", "2026-11-23")).toBe("2026-11-06");
    expect(completeFrom("2026-11-30T23:59:59Z", "2026-12-01")).toBe("2026-12-01");
  });

  it("is null without a whole page, or when the last update read is today", () => {
    expect(completeFrom(null, "2026-11-23")).toBeNull();
    expect(completeFrom("2026-11-23T08:00:00Z", "2026-11-23")).toBeNull();
  });
});

describe("parseReviewsPage and parseThreadsPage", () => {
  it("map a further page with the pull request's author for pr-author", () => {
    const review = (login: string) => ({
      url: `https://github.com/acme/widgets/pull/5#pullrequestreview-${login}`,
      state: "CHANGES_REQUESTED",
      submittedAt: "2026-11-10T10:00:00Z",
      author: { __typename: "User", login },
    });
    const json = {
      data: {
        repository: { pullRequest: { reviews: connection([review("dev"), review("mona")], "c2") } },
      },
    };
    const page = parseReviewsPage(json, "dev");
    expect(page.next).toBe("c2");
    expect(page.reviews.map((r) => r.author)).toEqual(["pr-author", "human"]);
    const fourth = apiThread(4004, "2026-11-20T08:45:00Z", "src/util.ts", 40, actor("User", "x"));
    const threadsJson = {
      data: { repository: { pullRequest: { reviewThreads: connection([fourth]) } } },
    };
    const threads = parseThreadsPage(threadsJson, "octo-dev");
    expect(threads).toEqual({
      threads: [
        {
          url: "https://github.com/acme/widgets/pull/8#discussion_r4004",
          createdAt: "2026-11-20T08:45:00Z",
          path: "src/util.ts",
          line: 40,
          author: "human",
        },
      ],
      next: null,
    });
  });
});

describe("buildCorrectionSnapshot", () => {
  it("keeps pulls updated from since on, each once, sorted, with keys in schema order", () => {
    const review = (minute: string, n: string) => ({
      url: `https://github.com/acme/widgets/pull/2#pullrequestreview-${n}`,
      state: "COMMENTED" as const,
      submittedAt: `2026-11-03T10:${minute}:00Z`,
      author: "human" as const,
    });
    const reviews = [review("30", "b"), review("10", "c"), review("30", "a")];
    const data = {
      repo: "acme/widgets",
      since: "2026-11-02",
      fetchedAt: FETCHED_AT,
      pulls: [
        pull(4, "2026-11-04T00:00:00Z"),
        pull(2, "2026-11-03T00:00:00Z", { headRefName: "old", reviews }),
        pull(1, "2026-11-01T23:59:59Z"),
        pull(2, "2026-11-03T00:00:00Z", { reviews }),
      ],
    };
    const snapshot = buildCorrectionSnapshot(data);
    expect(snapshot.since).toBe("2026-11-02");
    expect(snapshot.pulls.map((p) => [p.number, p.headRefName])).toEqual([
      [2, "agent/2-x"],
      [4, "agent/4-x"],
    ]);
    expect(snapshot.pulls[0]?.reviews.map((r) => r.url.slice(-1))).toEqual(["c", "a", "b"]);
    const text = serializeCorrectionSnapshot(snapshot);
    expect(text).toBe(
      serializeCorrectionSnapshot({ ...data, pulls: [...snapshot.pulls].reverse() }),
    );
    expect(Object.keys(JSON.parse(text) as object)).toEqual([
      "schema",
      "repo",
      "since",
      "fetchedAt",
      "pulls",
    ]);
    expect(text).not.toContain("updatedAt");
    expect(text.endsWith("}\n")).toBe(true);
  });

  it("refuses collected data that breaks the schema", () => {
    const data = {
      repo: "acme/widgets",
      since: "2026-11-01",
      fetchedAt: FETCHED_AT,
      pulls: [pull(3, "2026-11-04T00:00:00Z", { state: "merged" })],
    };
    expect(() => buildCorrectionSnapshot(data)).toThrow(CorrectionSnapshotError);
  });
});

type Review = CollectedPull["reviews"][number];
type Thread = CollectedPull["threads"][number];

const review = (
  n: number,
  id: number,
  at: string,
  state: Review["state"],
  author: Review["author"],
) => ({
  url: `${PULL}/${String(n)}#pullrequestreview-${String(id)}`,
  state,
  submittedAt: at,
  author,
});

const thread = (
  n: number,
  id: number,
  at: string,
  line: number | null,
  author: Thread["author"],
) => ({
  url: `${PULL}/${String(n)}#discussion_r${String(id)}`,
  createdAt: at,
  path: "src/app.ts",
  line,
  author,
});

const closed = (at: string) => ({ state: "closed" as const, closedAt: at });

/** A checked snapshot since 2026-11-01 of `pulls`. */
function snapshotOf(...pulls: CollectedPull[]): CorrectionSnapshot {
  return buildCorrectionSnapshot({
    repo: "acme/widgets",
    since: "2026-11-01",
    fetchedAt: FETCHED_AT,
    pulls,
  });
}

const LATE = "2026-11-22T00:00:00Z";

/**
 * One signal of each kind that counts on agent PRs #3 (closed) and #4 (open), and on #4, #6 (a
 * `smoke/` probe, closed) and #7 (merged) each kind that does not.
 */
function mixedSnapshot(): CorrectionSnapshot {
  const at = (hour: number) => `2026-11-19T${String(hour).padStart(2, "0")}:00:00Z`;
  return snapshotOf(
    pull(3, LATE, { ...closed("2026-11-20T23:30:00Z"), headRefName: "agent/3-retry" }),
    pull(4, LATE, {
      reviews: [
        review(4, 11, at(1), "CHANGES_REQUESTED", "bot"),
        review(4, 12, at(2), "CHANGES_REQUESTED", "pr-author"),
        review(4, 13, at(3), "CHANGES_REQUESTED", "unknown"),
        review(4, 14, at(4), "CHANGES_REQUESTED", "human"),
        review(4, 15, at(5), "APPROVED", "human"),
        review(4, 16, at(6), "COMMENTED", "human"),
        review(4, 17, at(7), "DISMISSED", "human"),
      ],
      threads: [
        thread(4, 21, at(1), 9, "bot"),
        thread(4, 22, at(2), 9, "pr-author"),
        thread(4, 23, at(3), 9, "unknown"),
        thread(4, 24, at(4), 12, "human"),
        thread(4, 25, at(5), null, "human"),
      ],
    }),
    pull(6, LATE, {
      ...closed(at(9)),
      headRefName: "smoke/protected",
      reviews: [review(6, 31, at(8), "CHANGES_REQUESTED", "human")],
      threads: [thread(6, 32, at(8), 1, "human")],
    }),
    pull(7, LATE, {
      state: "merged",
      closedAt: at(10),
      mergedAt: at(10),
      reviews: [review(7, 41, at(9), "APPROVED", "human")],
    }),
  );
}

describe("snapshotCorrections (github signals)", () => {
  it("queues the human change request, the human thread starts and the close of agent PRs, nothing else", () => {
    expect(snapshotCorrections(mixedSnapshot(), "2026-11-01", "agent/")).toEqual([
      {
        date: "2026-11-20",
        class: "unclassified",
        source: `${PULL}/3`,
        note: "closed agent PR: #3 (agent/3-retry) closed without merge",
        rule: null,
      },
      {
        date: "2026-11-19",
        class: "unclassified",
        source: `${PULL}/4#pullrequestreview-14`,
        note: "changes requested: on agent PR #4",
        rule: null,
      },
      {
        date: "2026-11-19",
        class: "unclassified",
        source: `${PULL}/4#discussion_r24`,
        note: "review comment: on agent PR #4 at src/app.ts:12",
        rule: null,
      },
      {
        date: "2026-11-19",
        class: "unclassified",
        source: `${PULL}/4#discussion_r25`,
        note: "review comment: on agent PR #4 at src/app.ts",
        rule: null,
      },
    ]);
  });

  it("dates each signal by the UTC date of its own instant and leaves out those before since", () => {
    const snapshot = snapshotOf(
      pull(3, LATE, closed("2026-11-09T23:59:59Z")),
      pull(4, LATE, closed("2026-11-10T00:00:00Z")),
      pull(5, LATE, {
        reviews: [review(5, 11, "2026-11-09T23:00:00Z", "CHANGES_REQUESTED", "human")],
        threads: [thread(5, 21, "2026-11-10T23:30:00Z", 1, "human")],
      }),
    );
    const entries = snapshotCorrections(snapshot, "2026-11-10", "agent/");
    expect(entries.map(({ date, source }) => `${date} ${source}`)).toEqual([
      `2026-11-10 ${PULL}/4`,
      `2026-11-10 ${PULL}/5#discussion_r21`,
    ]);
  });

  it("takes the agent branch prefix it is given; other pulls give nothing", () => {
    const snapshot = snapshotOf(
      pull(3, LATE, { ...closed("2026-11-20T10:00:00Z"), headRefName: "bot/3-x" }),
      pull(4, LATE, { ...closed("2026-11-20T10:00:00Z"), headRefName: "agent/4-x" }),
    );
    expect(snapshotCorrections(snapshot, "2026-11-01", "bot/").map((e) => e.source)).toEqual([
      `${PULL}/3`,
    ]);
    expect(snapshotCorrections(snapshot, "2026-11-01", "agents/")).toEqual([]);
  });

  it("notes hold the kind, PR number, branch, path and line, never a login or text", () => {
    const notes = snapshotCorrections(mixedSnapshot(), "2026-11-01", "agent/").map((e) => e.note);
    for (const note of notes) {
      expect(note).toMatch(
        /^(?:changes requested: on agent PR #\d+|review comment: on agent PR #\d+ at src\/app\.ts(?::\d+)?|closed agent PR: #\d+ \(agent\/[\w-]+\) closed without merge)$/,
      );
    }
  });

  it("keeps every source on a later fetch of the same pull requests; only a new review is new", () => {
    const first = snapshotCorrections(mixedSnapshot(), "2026-11-01", "agent/");
    const later = structuredClone(mixedSnapshot());
    const four = later.pulls.find((p) => p.number === 4);
    four?.reviews.push(review(4, 18, "2026-11-21T09:00:00Z", "CHANGES_REQUESTED", "human"));
    const refetched = snapshotCorrections(
      parseCorrectionSnapshot({ ...later, fetchedAt: "2026-11-24T12:00:00Z" }),
      "2026-11-01",
      "agent/",
    );
    expect(newCorrections(first, refetched).map((e) => e.source)).toEqual([
      `${PULL}/4#pullrequestreview-18`,
    ]);
  });
});
