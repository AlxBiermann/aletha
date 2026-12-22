import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EVIDENCE_REVIEW_MARKER, parseGithubSnapshot } from "@aletha/core";
import { afterEach, describe, expect, it } from "vitest";
import { metricsApi } from "../testing/index.ts";
import { runFetch } from "./fetch.ts";

const { fixture, fixtures, json, stubbed } = metricsApi;

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface PullNode {
  readonly number: number;
  readonly headRefOid: string;
  mergedBy: unknown;
  reviews: { nodes: unknown[] };
}
interface Page {
  readonly data: { repository: { pullRequests: { pageInfo: object; nodes: PullNode[] } } };
}

const actor = (login: string, type = "User") => ({ __typename: type, login });
/** The head PR 12 of the fixtures was merged with. */
const MERGED_HEAD = (
  JSON.parse(fixture("graphql-page-1.json")) as Page
).data.repository.pullRequests.nodes.find(({ number }) => number === 12)?.headRefOid;
const approval = (body: string, author: unknown = actor("reader")) => ({
  state: "APPROVED",
  submittedAt: "2026-11-05T08:00:00Z",
  body,
  authorCanPushToRepository: true,
  commit: { oid: MERGED_HEAD },
  author,
});

/** Fetches PR 12 of the fixtures with `reviews` and `mergedBy`; the file's text and its `review`. */
async function reviewWith(reviews: unknown[], mergedBy: unknown = actor("merger")) {
  const page = JSON.parse(fixture("graphql-page-1.json")) as Page;
  const { pullRequests } = page.data.repository;
  pullRequests.pageInfo = { hasNextPage: false, endCursor: null };
  pullRequests.nodes = pullRequests.nodes
    .filter(({ number }) => number === 12)
    .map((node) => ({ ...node, mergedBy, reviews: { nodes: reviews } }));
  const dir = mkdtempSync(join(tmpdir(), "aletha-reviews-"));
  temps.push(dir);
  const result = await stubbed(
    runFetch,
    (request) => (request.method === "POST" ? json(page) : fixtures(request)),
    { dir },
  );
  expect([result.code, result.err]).toEqual([0, []]);
  const text = readFileSync(result.file, "utf8");
  return { text, review: parseGithubSnapshot(JSON.parse(text)).pulls[0]?.review };
}

describe("metrics fetch: approval kinds", () => {
  it.each([
    ["the marker alone", EVIDENCE_REVIEW_MARKER, "evidence"],
    ["the marker as first line, CRLF", `${EVIDENCE_REVIEW_MARKER}\r\nThe proofs hold.`, "evidence"],
    ["the marker on a later line", `LGTM\n${EVIDENCE_REVIEW_MARKER}`, "diff"],
    ["text beside the marker", `${EVIDENCE_REVIEW_MARKER} and the diff`, "diff"],
    ["an empty body", "", "diff"],
  ])("%s", async (_name, body, kind) => {
    const { review } = await reviewWith([approval(body)]);
    expect(review?.approvals).toEqual([
      {
        state: "APPROVED",
        submittedAt: "2026-11-05T08:00:00Z",
        kind,
        mayWrite: true,
        onMergedHead: true,
      },
    ]);
  });

  it("says of each approval whether its author may write and whether it is for the merged head", async () => {
    const outsider = { ...approval(""), authorCanPushToRepository: false };
    const older = { ...approval(""), commit: { oid: "0".repeat(40) } };
    const gone = { ...approval(""), commit: null };
    const facts = async (given: unknown) => (await reviewWith([given])).review?.approvals[0];
    expect(await facts(outsider)).toMatchObject({ mayWrite: false, onMergedHead: true });
    expect(await facts(older)).toMatchObject({ mayWrite: true, onMergedHead: false });
    expect(await facts(gone)).toMatchObject({ mayWrite: true, onMergedHead: false });
  });

  it("leaves out a bot's approval, keeps a deleted account's, and says who merged by kind", async () => {
    const bots = [approval("", actor("scan", "Bot")), approval("", actor("scan[bot]"))];
    expect((await reviewWith(bots, actor("agent", "Bot"))).review).toEqual({
      mergedBy: "bot",
      approvals: [],
    });
    expect((await reviewWith([approval("", null)], null)).review).toMatchObject({
      mergedBy: "unknown",
      approvals: [{ kind: "diff" }],
    });
    // `octo-agent` opened PR 12.
    expect((await reviewWith([], actor("Octo-Agent"))).review?.mergedBy).toBe("pr-author");
  });

  it("stores neither the text nor a login", async () => {
    const { text } = await reviewWith([approval(`${EVIDENCE_REVIEW_MARKER}\nsecret words`)]);
    expect(text).toContain('"kind": "evidence"');
    for (const word of ["secret words", "aletha:evidence-review", "reader", "merger", "octo"]) {
      expect(text).not.toContain(word);
    }
  });

  it("asks for approvals only and refuses an answer without them", async () => {
    const page = JSON.parse(fixture("graphql-page-1.json")) as Page;
    for (const node of page.data.repository.pullRequests.nodes) {
      Reflect.deleteProperty(node, "reviews");
    }
    const dir = mkdtempSync(join(tmpdir(), "aletha-reviews-"));
    temps.push(dir);
    const { code, err, seen } = await stubbed(runFetch, () => json(page), { dir });
    expect(code).toBe(1);
    expect(err.join("\n")).toContain("data.repository.pullRequests.nodes.0.reviews: required");
    expect(seen[0]?.body).toContain("reviews(first: 100, states: APPROVED)");
  });
});
