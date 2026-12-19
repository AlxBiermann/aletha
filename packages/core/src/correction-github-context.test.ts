import { describe, expect, it } from "vitest";
import {
  CORRECTION_CONTEXT_PULLS_QUERY,
  CORRECTION_CONTEXT_THREADS_QUERY,
  CORRECTION_PULLS_QUERY,
  CORRECTION_REVIEWS_QUERY,
  CORRECTION_THREADS_QUERY,
  CorrectionSnapshotError,
  buildCorrectionScreening,
  buildCorrectionSnapshot,
  pageEndsBefore,
  parseContextThreadsPage,
  parseCorrectionContextPullsPage,
  parseCorrectionPullsPage,
  parseCorrectionScreening,
  parseCorrectionSnapshot,
  parseThreadsPage,
  screeningCandidates,
  serializeCorrectionScreening,
  serializeCorrectionSnapshot,
  snapshotCorrections,
} from "./index.ts";
import type { CollectedContextPull, CollectedScreening, PagedContextPull } from "./index.ts";

const PULL = "https://github.com/acme/widgets/pull";
const SINCE = "2026-11-10";
const PREFIX = "agent/";
const human = { __typename: "User", login: "monalisa" };
const HUNK_1 = "@@ -1,2 +1,2 @@\n-const a = 1;\n+const b = 1;";
const HUNK_2 = "@@ -9,2 +9,2 @@\n-const c = 2;\n+const d = 2;";
const HUNK_3 = "@@ -20 +20 @@\n-old\n+new";

/** Every text the pages hold: none may appear in an error, and only eligible ones in a file. */
const TEXTS = new Set<string>();

/** Item `i` of `items`, which must exist. */
function at<T>(items: readonly T[], i: number): T {
  const item = items[i];
  if (item === undefined) throw new Error(`no item ${String(i)}`);
  return item;
}

const connection = (nodes: unknown[], endCursor: string | null = null) => ({
  pageInfo: { hasNextPage: endCursor !== null, endCursor },
  nodes,
});

/** A thread of pull request `pr` by its first comment, with a body and hunk unless `more` says. */
function apiThread(pr: number, id: number, at: string, more: Record<string, unknown> = {}) {
  const comment = {
    url: `${PULL}/${String(pr)}#discussion_r${String(id)}`,
    createdAt: at,
    path: `src/f${String(id)}.ts`,
    line: 3,
    state: "SUBMITTED",
    author: human,
    body: `Body of ${String(id)}`,
    diffHunk: `@@ -1 +1 @@ hunk ${String(id)}`,
    ...more,
  };
  for (const text of [comment.body, comment.diffHunk])
    if (typeof text === "string") TEXTS.add(text);
  return { comments: { nodes: [comment] } };
}

/** A pull request node: open, `agent/<n>-x`, by `octo-dev`, unless `more` says. */
const apiPull = (number: number, more: Record<string, unknown>) => ({
  number,
  url: `${PULL}/${String(number)}`,
  headRefName: `agent/${String(number)}-x`,
  state: "OPEN",
  createdAt: "2026-11-04T09:00:00Z",
  closedAt: null,
  mergedAt: null,
  updatedAt: "2026-11-20T10:00:00Z",
  author: { login: "octo-dev" },
  reviews: connection([]),
  reviewThreads: connection([]),
  ...more,
});

const pullsPage = (nodes: unknown[], endCursor: string | null) => ({
  data: { repository: { pullRequests: connection(nodes, endCursor) } },
});

const threadsPage = (nodes: unknown[], endCursor: string | null = null) => ({
  data: { repository: { pullRequest: { reviewThreads: connection(nodes, endCursor) } } },
});

/**
 * The round trip's pages: #8 on page 1 with a stale text, again on page 2 (a page shift: the last
 * one wins) with equal bodies on distinct hunks, nodes out of time order and a continuation thread
 * page; #7 closed with a human thread; #6 updated before `SINCE` ends the paging.
 */
function roundTripPages(): Record<string, unknown> {
  const review = {
    url: `${PULL}/8#pullrequestreview-3001`,
    state: "CHANGES_REQUESTED",
    submittedAt: "2026-11-19T08:00:00Z",
    author: human,
  };
  const pull8 = (updatedAt: string, first: string) =>
    apiPull(8, {
      updatedAt,
      reviews: connection([review]),
      reviewThreads: connection(
        [
          apiThread(8, 4002, "2026-11-19T10:00:00Z", { body: "Same words", diffHunk: HUNK_2 }),
          apiThread(8, 4001, "2026-11-19T09:00:00Z", { body: first, diffHunk: HUNK_1 }),
        ],
        "t2",
      ),
    });
  const closed = {
    state: "CLOSED",
    closedAt: "2026-11-15T10:00:00Z",
    updatedAt: "2026-11-15T10:00:00Z",
  };
  return {
    null: pullsPage(
      [
        pull8("2026-11-20T10:00:00Z", "Stale words"),
        apiPull(7, {
          ...closed,
          reviewThreads: connection([apiThread(7, 7001, "2026-11-14T09:00:00Z")]),
        }),
      ],
      "p2",
    ),
    p2: pullsPage(
      [
        pull8("2026-11-21T10:00:00Z", "Same words"),
        apiPull(6, { updatedAt: "2026-11-01T10:00:00Z" }),
      ],
      "p3",
    ),
    "8:t2": threadsPage([apiThread(8, 4003, "2026-11-19T11:00:00Z", { diffHunk: HUNK_3 })]),
  };
}

/** A GraphQL call: the query and its variables in, the response JSON out. */
type Graphql = (query: string, variables: Record<string, unknown>) => unknown;

/** A GraphQL stub over `pages`, keyed by cursor or `<number>:<cursor>`, recording every request. */
function serve(pages: Record<string, unknown>) {
  const asked: { query: string; variables: Record<string, unknown> }[] = [];
  const graphql: Graphql = (query, variables) => {
    asked.push({ query, variables });
    const key =
      "number" in variables
        ? `${String(variables.number)}:${String(variables.cursor)}`
        : String(variables.cursor);
    if (!(key in pages)) throw new Error(`no page ${key}`);
    return pages[key];
  };
  return { asked, graphql };
}

/** A page of further threads with their texts. */
interface ThreadsPage {
  readonly threads: CollectedContextPull["threads"];
  readonly texts: CollectedContextPull["texts"];
  readonly next: string | null;
}

interface Paging {
  readonly pullsQuery: string;
  readonly threadsQuery: string;
  readonly pulls: (json: unknown) => { pulls: readonly PagedContextPull[]; next: string | null };
  readonly threads: (json: unknown, author: string | null) => ThreadsPage;
}

/** The snapshot's own queries and mapping, with no texts. */
const METADATA: Paging = {
  pullsQuery: CORRECTION_PULLS_QUERY,
  threadsQuery: CORRECTION_THREADS_QUERY,
  pulls: (json) => {
    const page = parseCorrectionPullsPage(json);
    return { ...page, pulls: page.pulls.map((p) => ({ ...p, pull: { ...p.pull, texts: [] } })) };
  },
  threads: (json, author) => ({ ...parseThreadsPage(json, author), texts: [] }),
};

/** The opted-in screening queries and mapping. */
const SCREENING: Paging = {
  pullsQuery: CORRECTION_CONTEXT_PULLS_QUERY,
  threadsQuery: CORRECTION_CONTEXT_THREADS_QUERY,
  pulls: parseCorrectionContextPullsPage,
  threads: parseContextThreadsPage,
};

/** What `correct fetch` collects through `paging`: its page loop, with continuation thread pages. */
function collect(graphql: Graphql, paging: Paging, since = SINCE): CollectedScreening {
  const pulls: CollectedContextPull[] = [];
  for (let cursor: string | null = null; ;) {
    const page = paging.pulls(
      graphql(paging.pullsQuery, { owner: "acme", name: "widgets", cursor }),
    );
    for (const paged of page.pulls) {
      if (Date.parse(paged.pull.updatedAt) < Date.parse(`${since}T00:00:00Z`)) continue;
      const threads = [...paged.pull.threads];
      const texts = [...paged.pull.texts];
      for (let after = paged.threadsAfter; after !== null;) {
        const variables = {
          owner: "acme",
          name: "widgets",
          number: paged.pull.number,
          cursor: after,
        };
        const more = paging.threads(graphql(paging.threadsQuery, variables), paged.author);
        threads.push(...more.threads);
        texts.push(...more.texts);
        after = more.next;
      }
      pulls.push({ ...paged.pull, threads, texts });
    }
    if (page.next === null || pageEndsBefore(page, since)) break;
    cursor = page.next;
  }
  return { repo: "acme/widgets", since, fetchedAt: "2026-11-23T12:00:00Z", pulls };
}

/** The issues `read` throws as a `CorrectionSnapshotError`; no text of the pages in its message. */
function issuesOf(read: () => unknown): readonly string[] {
  try {
    read();
  } catch (error) {
    if (!(error instanceof CorrectionSnapshotError)) throw error;
    for (const text of TEXTS) expect(error.message).not.toContain(text);
    return error.issues;
  }
  throw new Error("it parsed");
}

/** The round trip's screening snapshot as parsed JSON. */
function roundTripJson(): Record<string, unknown> {
  const screening = buildCorrectionScreening(
    collect(serve(roundTripPages()).graphql, SCREENING),
    PREFIX,
  );
  return JSON.parse(serializeCorrectionScreening(screening)) as Record<string, unknown>;
}

const contextRows = (
  contexts: readonly { pull: number; source: string; body: string; diffHunk: string }[],
) =>
  contexts.map(({ pull, source, body, diffHunk }) => [pull, source.split("#")[1], body, diffHunk]);

describe("metadata stays private", () => {
  it("never asks the snapshot's queries for text, on any page", () => {
    for (const query of [
      CORRECTION_PULLS_QUERY,
      CORRECTION_REVIEWS_QUERY,
      CORRECTION_THREADS_QUERY,
    ]) {
      expect(query).not.toMatch(/body|diffHunk|title|files|diff\b/);
    }
    const { asked, graphql } = serve(roundTripPages());
    collect(graphql, METADATA);
    expect(asked.map(({ query }) => query)).toEqual([
      CORRECTION_PULLS_QUERY,
      CORRECTION_THREADS_QUERY,
      CORRECTION_PULLS_QUERY,
      CORRECTION_THREADS_QUERY,
    ]);
  });

  it("keeps the snapshot bytes and signals of the same pages with or without screening", () => {
    const metadata = collect(serve(roundTripPages()).graphql, METADATA);
    const bytes = serializeCorrectionSnapshot(buildCorrectionSnapshot(metadata));
    for (const text of TEXTS) expect(bytes).not.toContain(text);
    const screening = buildCorrectionScreening(
      collect(serve(roundTripPages()).graphql, SCREENING),
      PREFIX,
    );
    expect(serializeCorrectionSnapshot(screening.snapshot)).toBe(bytes);
    const old = snapshotCorrections(parseCorrectionSnapshot(JSON.parse(bytes)), SINCE, PREFIX);
    expect(old.length).toBe(6);
    expect(screeningCandidates(screening, SINCE, PREFIX).signals).toEqual(old);
    const plain = parseCorrectionScreening(JSON.parse(bytes), PREFIX);
    expect(plain.contexts).toEqual([]);
    expect(screeningCandidates(plain, SINCE, PREFIX)).toEqual({ signals: old, pulls: [] });
  });

  it("refuses a body, a hunk, a login and schema 2 in the schema-1 reader", () => {
    const screening = roundTripJson();
    const snapshot = screening.snapshot as { pulls: { threads: Record<string, unknown>[] }[] };
    const withThread = (key: string, value: string) => {
      const copy = structuredClone(snapshot);
      at(at(copy.pulls, 1).threads, 0)[key] = value;
      return copy;
    };
    expect(issuesOf(() => parseCorrectionSnapshot(withThread("body", "Same words")))).toEqual([
      "pulls.1.threads.0.body: unknown key",
    ]);
    expect(issuesOf(() => parseCorrectionSnapshot(withThread("diffHunk", HUNK_1)))).toEqual([
      "pulls.1.threads.0.diffHunk: unknown key",
    ]);
    expect(issuesOf(() => parseCorrectionSnapshot(withThread("login", "monalisa")))).toEqual([
      "pulls.1.threads.0.login: unknown key",
    ]);
    expect(issuesOf(() => parseCorrectionSnapshot(screening))).toEqual(
      expect.arrayContaining(["snapshot: unknown key", "contexts: unknown key"]),
    );
    expect(issuesOf(() => parseCorrectionSnapshot({ ...snapshot, schema: 2 }))).toEqual([
      "schema: Invalid input: expected 1",
    ]);
  });
});

describe("context follows the thread", () => {
  it("asks exactly for the first comment's body and hunk, also on the continuation page", () => {
    const withText = (query: string) =>
      query.replace("line state author", "line state body diffHunk author");
    expect(CORRECTION_CONTEXT_PULLS_QUERY).toBe(withText(CORRECTION_PULLS_QUERY));
    expect(CORRECTION_CONTEXT_THREADS_QUERY).toBe(withText(CORRECTION_THREADS_QUERY));
    expect(CORRECTION_CONTEXT_PULLS_QUERY.match(/body/g)).toHaveLength(1);
    const { asked, graphql } = serve(roundTripPages());
    collect(graphql, SCREENING);
    expect(asked.map(({ query, variables }) => [query, variables.cursor ?? null])).toEqual([
      [CORRECTION_CONTEXT_PULLS_QUERY, null],
      [CORRECTION_CONTEXT_THREADS_QUERY, "t2"],
      [CORRECTION_CONTEXT_PULLS_QUERY, "p2"],
      [CORRECTION_CONTEXT_THREADS_QUERY, "t2"],
    ]);
  });

  it("pairs each body with its own hunk, the last pull winning, in canonical bytes", () => {
    const json = roundTripJson();
    expect(Object.keys(json)).toEqual(["schema", "snapshot", "contexts"]);
    expect(json.schema).toBe(2);
    const rows = contextRows(json.contexts as never);
    expect(rows).toEqual([
      [7, "discussion_r7001", "Body of 7001", "@@ -1 +1 @@ hunk 7001"],
      [8, "discussion_r4001", "Same words", HUNK_1],
      [8, "discussion_r4002", "Same words", HUNK_2],
      [8, "discussion_r4003", "Body of 4003", HUNK_3],
    ]);
    const parsed = parseCorrectionScreening(json, PREFIX);
    const bytes = serializeCorrectionScreening(parsed);
    expect(bytes).toBe(`${JSON.stringify(json, null, 2)}\n`);
    const reordered = { ...parsed, contexts: [...parsed.contexts].reverse() };
    expect(serializeCorrectionScreening(reordered)).toBe(bytes);
    expect(bytes).not.toContain("Stale words");
  });

  it("reapplies the collecting date and branch prefix on read", () => {
    const screening = parseCorrectionScreening(roundTripJson(), PREFIX);
    const read = screeningCandidates(screening, SINCE, PREFIX);
    expect(read.signals).toEqual(snapshotCorrections(screening.snapshot, SINCE, PREFIX));
    expect(read.signals.map((entry) => entry.note.split(":")[0])).toEqual([
      "review comment",
      "closed agent PR",
      "changes requested",
      "review comment",
      "review comment",
      "review comment",
    ]);
    expect(
      read.pulls.map((pull) => [pull.number, pull.reviews.map((r) => r.source.split("#")[1])]),
    ).toEqual([
      [7, ["discussion_r7001"]],
      [8, ["discussion_r4001", "discussion_r4002", "discussion_r4003"]],
    ]);
    expect(read.pulls[1]?.reviews[1]).toEqual({
      source: `${PULL}/8#discussion_r4002`,
      date: "2026-11-19",
      path: "src/f4002.ts",
      line: 3,
      body: "Same words",
      diffHunk: HUNK_2,
    });
    const later = screeningCandidates(screening, "2026-11-15", PREFIX);
    expect(later.signals).toEqual(snapshotCorrections(screening.snapshot, "2026-11-15", PREFIX));
    expect(later.pulls.map((pull) => pull.number)).toEqual([8]);
    expect(screeningCandidates(screening, SINCE, "bot/")).toEqual({ signals: [], pulls: [] });
  });
});

/** Pages with every kind of thread that gives no text, and one that does (5009). */
function eligibilityPages(): Record<string, unknown> {
  const owner = { __typename: "User", login: "Octo-Dev" };
  return {
    null: pullsPage(
      [
        apiPull(5, {
          reviewThreads: connection(
            [
              apiThread(5, 5001, "2026-11-19T09:01:00Z", {
                author: { __typename: "Bot", login: "copilot" },
              }),
              apiThread(5, 5002, "2026-11-19T09:02:00Z", { author: owner }),
              apiThread(5, 5003, "2026-11-19T09:03:00Z", { author: null }),
              apiThread(5, 5004, "2026-11-19T09:04:00Z", { state: "PENDING" }),
              apiThread(5, 5005, "2026-11-05T09:05:00Z"),
              apiThread(5, 5006, "2026-11-19T09:06:00Z", { body: undefined }),
              apiThread(5, 5007, "2026-11-19T09:07:00Z", { diffHunk: null }),
              apiThread(5, 5008, "2026-11-19T09:08:00Z", { body: " \n\t" }),
            ],
            "t2",
          ),
        }),
        apiPull(11, {
          headRefName: "smoke/11",
          reviewThreads: connection([apiThread(11, 1101, "2026-11-19T09:00:00Z")]),
        }),
      ],
      null,
    ),
    "5:t2": threadsPage([
      apiThread(5, 5009, "2026-11-19T09:09:00Z"),
      apiThread(5, 5010, "2026-11-19T09:10:00Z", {
        author: { __typename: "User", login: "x[bot]" },
      }),
    ]),
  };
}

describe("only eligible context", () => {
  it("drops the text of bots, the author, deleted accounts, pending, other and earlier threads", () => {
    const collected = collect(serve(eligibilityPages()).graphql, SCREENING);
    const texts = collected.pulls.map((pull) => [
      pull.number,
      pull.texts.map((t) => t.source.split("_r")[1]),
    ]);
    expect(texts).toEqual([
      [5, ["5005", "5009"]],
      [11, ["1101"]],
    ]);
    const screening = buildCorrectionScreening(collected, PREFIX);
    expect(contextRows(screening.contexts)).toEqual([
      [5, "discussion_r5009", "Body of 5009", "@@ -1 +1 @@ hunk 5009"],
    ]);
    const bytes = serializeCorrectionScreening(screening);
    for (const id of [5001, 5002, 5003, 5004, 5005, 5008, 5010, 1101]) {
      expect(bytes).not.toContain(`Body of ${String(id)}`);
    }
    expect(bytes).not.toContain("Octo-Dev");
    expect(bytes).not.toContain("monalisa");
  });

  it("keeps the signal of a thread with a missing body, a missing hunk or blank text, without a candidate", () => {
    const screening = buildCorrectionScreening(
      collect(serve(eligibilityPages()).graphql, SCREENING),
      PREFIX,
    );
    const read = screeningCandidates(screening, SINCE, PREFIX);
    expect(read.signals.map((entry) => entry.source.split("_r")[1])).toEqual([
      "5006",
      "5007",
      "5008",
      "5009",
    ]);
    expect(read.signals).toEqual(snapshotCorrections(screening.snapshot, SINCE, PREFIX));
    expect(
      read.pulls.map((pull) => [pull.number, pull.reviews.map((r) => r.source.split("_r")[1])]),
    ).toEqual([[5, ["5009"]]]);
  });

  it("drops text outside a later, partial date window", () => {
    const collected = collect(serve(roundTripPages()).graphql, SCREENING);
    const partial = buildCorrectionScreening({ ...collected, since: "2026-11-19" }, PREFIX);
    expect(partial.snapshot.pulls.map((pull) => pull.number)).toEqual([8]);
    expect(contextRows(partial.contexts).map((row) => row[1])).toEqual([
      "discussion_r4001",
      "discussion_r4002",
      "discussion_r4003",
    ]);
    const next = buildCorrectionScreening({ ...collected, since: "2026-11-20" }, PREFIX);
    expect(next.contexts).toEqual([]);
    expect(serializeCorrectionScreening(next)).not.toContain("Same words");
  });
});

type Envelope = {
  schema: unknown;
  snapshot: {
    since: string;
    pulls: ({ reviews: { url: string }[]; threads: Record<string, unknown>[] } & Record<
      string,
      unknown
    >)[];
  };
  contexts: Record<string, unknown>[];
} & Record<string, unknown>;

/** The issues of the round trip's screening snapshot with `change` applied to a copy. */
function refused(change: (envelope: Envelope) => void): readonly string[] {
  const envelope = roundTripJson() as Envelope;
  change(envelope);
  return issuesOf(() => parseCorrectionScreening(envelope, PREFIX));
}

describe("reject invalid context", () => {
  it("refuses an unknown version", () => {
    expect(refused((e) => (e.schema = 3))).toEqual(["schema: must be 1 or 2"]);
    expect(issuesOf(() => parseCorrectionScreening({ repo: "acme/widgets" }, PREFIX))).toEqual([
      "schema: must be 1 or 2",
    ]);
  });

  it("refuses an unknown field", () => {
    expect(refused((e) => (at(e.contexts, 0).author = "human"))).toEqual([
      "contexts.0.author: unknown key",
    ]);
    expect(refused((e) => (e.texts = []))).toEqual(["texts: unknown key"]);
  });

  it("refuses a wrong type or a blank text without quoting it", () => {
    expect(refused((e) => (at(e.contexts, 1).pull = "Same words"))[0]).toMatch(
      /^contexts\.1\.pull: /,
    );
    expect(refused((e) => (at(e.contexts, 1).diffHunk = 7))[0]).toMatch(/^contexts\.1\.diffHunk: /);
    expect(refused((e) => (at(e.contexts, 1).body = "  "))).toEqual([
      "contexts.1.body: must not be blank",
    ]);
  });

  it("refuses broken metadata", () => {
    expect(refused((e) => (at(e.snapshot.pulls, 1).state = "gone"))[0]).toMatch(
      /^snapshot\.pulls\.1\.state: /,
    );
    expect(refused((e) => (at(at(e.snapshot.pulls, 1).threads, 0).body = "Same words"))).toEqual([
      "snapshot.pulls.1.threads.0.body: unknown key",
    ]);
  });

  it("refuses a duplicate, a dangling and a cross-PR binding", () => {
    expect(refused((e) => e.contexts.push({ ...at(e.contexts, 1) }))).toEqual([
      "contexts.4.source: repeats contexts.1",
    ]);
    expect(refused((e) => (at(e.contexts, 1).source = `${PULL}/8#discussion_r9999`))).toEqual([
      "contexts.1.source: must link the first comment of a review thread",
    ]);
    const review = (e: Envelope) => at(at(e.snapshot.pulls, 1).reviews, 0).url;
    expect(refused((e) => (at(e.contexts, 1).source = review(e)))).toEqual([
      "contexts.1.source: must link a review thread, not a review or pull",
    ]);
    expect(refused((e) => (at(e.contexts, 1).pull = 7))).toEqual([
      "contexts.1.pull: must be the pull request of its thread",
    ]);
  });

  it("refuses a binding on a pull request outside the branch prefix", () => {
    expect(refused((e) => (at(e.snapshot.pulls, 1).headRefName = "smoke/8"))).toEqual(
      [1, 2, 3].map(
        (i) => `contexts.${String(i)}.pull: must be an agent pull request (branchPrefix)`,
      ),
    );
    expect(issuesOf(() => parseCorrectionScreening(roundTripJson(), "bot/"))).toHaveLength(4);
  });

  it("refuses an ambiguous, a non-human, an early and an unordered binding", () => {
    const ambiguous = refused((e) => {
      const copy = { ...at(at(e.snapshot.pulls, 1).threads, 0), createdAt: "2026-11-14T10:00:00Z" };
      at(e.snapshot.pulls, 0).threads.push(copy);
    });
    expect(ambiguous).toEqual(["contexts.1.source: is ambiguous: 2 links match"]);
    for (const author of ["bot", "pr-author", "unknown"]) {
      const issues = refused((e) => (at(at(e.snapshot.pulls, 1).threads, 0).author = author));
      expect(issues).toEqual(["contexts.1.source: must link a human's thread"]);
    }
    const early = refused(
      (e) => (at(at(e.snapshot.pulls, 1).threads, 0).createdAt = "2026-11-09T23:59:59Z"),
    );
    expect(early).toEqual(["contexts.1.source: must link a thread started on or after since"]);
    expect(refused((e) => e.contexts.reverse())).toEqual(["contexts: must be in snapshot order"]);
  });
});
