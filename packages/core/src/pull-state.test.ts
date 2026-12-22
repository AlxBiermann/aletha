import { describe, expect, it } from "vitest";
import { GithubResponseError, parseChangedFiles, parsePullAnswer } from "./index.ts";

const HEAD = "a".repeat(40);
const list = (nodes: unknown[], hasNextPage = false) => ({ pageInfo: { hasNextPage }, nodes });
const run = (name: string, status: string, conclusion: string | null) => ({
  __typename: "CheckRun",
  name,
  status,
  conclusion,
  isRequired: true,
  checkSuite: { app: { databaseId: 9 } },
});
const status = (context: string, state: string) => ({
  __typename: "StatusContext",
  context,
  state,
  isRequired: false,
});

function answer(contexts: unknown, change: Record<string, unknown> = {}) {
  const commit = { oid: HEAD, statusCheckRollup: { contexts } };
  const pullRequest = {
    id: "PR_1",
    number: 1,
    title: "Change",
    state: "OPEN",
    isDraft: false,
    isCrossRepository: false,
    headRefName: "agent/1",
    headRefOid: HEAD,
    baseRefName: "main",
    changedFiles: 2,
    mergeStateStatus: "CLEAN",
    author: null,
    mergeCommit: null,
    autoMergeRequest: null,
    closingIssuesReferences: { nodes: [{ number: 4 }] },
    latestOpinionatedReviews: list([{ state: "APPROVED" }, { state: "CHANGES_REQUESTED" }]),
    reviewThreads: list([{ isResolved: true }, { isResolved: false }]),
    commits: { nodes: [{ commit }] },
    ...change,
  };
  const defaultBranchRef = { name: "main", target: { oid: "c".repeat(40) } };
  return { data: { repository: { defaultBranchRef, pullRequest } } };
}

describe("a pull request as GitHub answers it", () => {
  it("only SUCCESS is green: neutral, skipped, cancelled and an error are not", () => {
    const contexts = list([
      run("ok", "COMPLETED", "SUCCESS"),
      ...["NEUTRAL", "SKIPPED", "CANCELLED", "FAILURE"].map((end) => run(end, "COMPLETED", end)),
      run("busy", "IN_PROGRESS", null),
      status("old", "SUCCESS"),
      status("bad", "ERROR"),
      status("soon", "PENDING"),
    ]);
    const { pull } = parsePullAnswer(answer(contexts));
    expect(pull.checks.map(({ name, state }) => `${name} ${state}`)).toEqual([
      "ok green",
      "NEUTRAL not green",
      "SKIPPED not green",
      "CANCELLED not green",
      "FAILURE not green",
      "busy running",
      "old green",
      "bad not green",
      "soon running",
    ]);
    expect([pull.changesRequested, pull.openThreads, pull.unread]).toEqual([1, 1, []]);
  });

  it("names every list GitHub cut off", () => {
    const cut = { latestOpinionatedReviews: list([], true), reviewThreads: list([], true) };
    const { pull } = parsePullAnswer(answer(list([], true), cut));
    expect(pull.unread).toEqual(["checks", "reviews", "review threads"]);
  });

  it("refuses an answer that lacks a field, naming it", () => {
    expect(() => parsePullAnswer(answer(list([]), { headRefOid: "main" }))).toThrow(
      GithubResponseError,
    );
    expect(() => parsePullAnswer(answer(list([]), { mergeStateStatus: "NEW" }))).toThrow(
      /mergeStateStatus/,
    );
  });
});

describe("the changed files", () => {
  const files = (count: number) => ({
    files: Array.from({ length: count }, (_, index) => ({ filename: `f${String(index)}` })),
  });

  it("holds both names of a renamed file", () => {
    const renamed = { files: [{ filename: "src/a.ts", previous_filename: "auth/a.ts" }] };
    expect(parseChangedFiles(renamed, 1)).toEqual(["src/a.ts", "auth/a.ts"]);
  });

  it("is unread when GitHub lists fewer than the pull request has, or as many as it can", () => {
    expect(parseChangedFiles(files(2), 3)).toBeNull();
    expect(parseChangedFiles(files(299), 299)).toHaveLength(299);
    expect(parseChangedFiles(files(300), 300)).toBeNull();
  });
});
