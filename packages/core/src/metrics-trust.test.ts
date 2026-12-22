import { describe, expect, it } from "vitest";
import { revertsByTarget } from "./metrics-reverts.ts";
import { windowTrust } from "./metrics-trust.ts";
import type { ChangeRow, SnapshotPull } from "./index.ts";

const sha = (n: number) => n.toString(16).padStart(40, "0");
type Review = NonNullable<SnapshotPull["review"]>;

/** The merge of every change here; day 14 is 11-15, day 15 is 11-16. */
const MERGED = "2026-11-01T12:00:00Z";
const BOT: Review = { mergedBy: "bot", approvals: [] };
const approval = (kind: "evidence" | "diff", submittedAt = "2026-11-01T11:00:00Z") => ({
  state: "APPROVED" as const,
  submittedAt,
  kind,
});

function row(n: number, extra: Partial<ChangeRow> = {}): ChangeRow {
  return {
    mergedAt: MERGED,
    commit: sha(n),
    pr: n,
    kind: "change",
    evidence: "yes",
    evidenceIssues: [n],
    mediaEvidence: false,
    revertedBy: null,
    reverts: null,
    ...extra,
  };
}

const revert = (n: number, target: number, mergedAt: string) =>
  row(n, { kind: "revert", reverts: sha(target), mergedAt });

const pull = (n: number, review: Review | undefined): SnapshotPull => ({
  number: n,
  headRefName: `agent/${String(n)}`,
  headSha: sha(n),
  createdAt: "2026-10-31T00:00:00Z",
  mergedAt: MERGED,
  mergeCommit: sha(n),
  firstCommitAt: null,
  ...(review === undefined ? {} : { review }),
});

interface Case {
  readonly rows: readonly ChangeRow[];
  readonly pulls: readonly SnapshotPull[];
  readonly day?: string;
}

/** `[trust_changes, trust_sample]` of the window from 11-01 to `day`. */
function trust({ rows, pulls, day = "2026-11-30" }: Case) {
  const data = { since: "2026-11-01", until: "2026-12-31", pulls };
  const history = { rows, byTarget: revertsByTarget(rows) };
  const columns = windowTrust(history, data, { first: "2026-11-01", day }, 1);
  return [columns.trust_changes, columns.trust_sample];
}

/** Whether the change #1 with `review` and the reverts `others` is in the numerator. */
const counts = (review: Review, others: ChangeRow[] = [], day?: string) =>
  trust({ rows: [row(1), ...others], pulls: [pull(1, review)], ...(day ? { day } : {}) })[0] === 1;

describe("trust quota", () => {
  it("leaves out a change with a diff approval, also beside one on the evidence", () => {
    expect(counts(BOT)).toBe(true);
    expect(counts({ mergedBy: "bot", approvals: [approval("diff")] })).toBe(false);
    expect(counts({ mergedBy: "human", approvals: [approval("evidence")] })).toBe(true);
    expect(counts({ mergedBy: "human", approvals: [approval("diff"), approval("evidence")] })).toBe(
      false,
    );
  });

  it("ignores an approval after the merge, which was no reason for it", () => {
    const late = "2026-11-01T12:00:01Z";
    expect(counts({ mergedBy: "bot", approvals: [approval("diff", late)] })).toBe(true);
    expect(counts({ mergedBy: "human", approvals: [approval("evidence", late)] })).toBe(false);
  });

  it("leaves out a merge by a person without any approval, a self-merge and a deleted account's", () => {
    for (const mergedBy of ["human", "pr-author", "unknown"] as const) {
      expect(counts({ mergedBy, approvals: [] })).toBe(false);
    }
  });

  it("leaves out a change reverted on day 14 and keeps one reverted on day 15", () => {
    expect(counts(BOT, [revert(2, 1, "2026-11-15T23:59:59Z")])).toBe(false);
    expect(counts(BOT, [revert(2, 1, "2026-11-16T00:00:00Z")])).toBe(true);
  });

  it("keeps a change whose revert was itself reverted, from that day on", () => {
    const reland = [revert(2, 1, "2026-11-03T09:00:00Z"), revert(3, 2, "2026-11-20T09:00:00Z")];
    expect(counts(BOT, reland, "2026-11-19")).toBe(false);
    expect(counts(BOT, reland, "2026-11-20")).toBe(true);
  });

  it("puts a change younger than 14 days in neither number", () => {
    const one = { rows: [row(1)], pulls: [pull(1, BOT)] };
    expect(trust({ ...one, day: "2026-11-14" })).toEqual([0, 0]);
    expect(trust({ ...one, day: "2026-11-15" })).toEqual([1, 1]);
  });

  it("counts merged pull requests only: no revert, no direct push, nothing before the window", () => {
    const rows = [
      row(1),
      revert(2, 9, MERGED),
      row(3, { pr: null }),
      row(4, { mergedAt: "2026-10-31T23:59:59Z" }),
    ];
    const pulls = [pull(1, BOT), pull(2, BOT), pull(4, BOT)];
    expect(trust({ rows, pulls })).toEqual([1, 1]);
  });

  it("is not measured when the snapshot holds a pull request without reviews", () => {
    expect(trust({ rows: [row(1)], pulls: [pull(1, BOT), pull(2, undefined)] })).toEqual([
      null,
      null,
    ]);
  });
});
