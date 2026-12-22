import { describe, expect, it } from "vitest";
import type { SnapshotPull } from "./github-snapshot.ts";
import type { ChangeRow } from "./metrics.ts";
import {
  SampleError,
  approvedBefore,
  drawSample,
  openSamples,
  parseSamples,
  sampleStatus,
  serializeSample,
} from "./sample-draw.ts";
import type { SampleRecord } from "./sample-draw.ts";

const sha = (n: number) => n.toString(16).padStart(40, "0");
const change = (n: number, day: string) => ({ commit: sha(n), mergedAt: `${day}T12:00:00Z` });

/** A stand-in hash that turns the order of the commits round, so the draw shows what it sorts by. */
const reversed = (text: string) =>
  text
    .slice(text.indexOf(":") + 1)
    .replace(/[0-9a-f]/g, (digit) => (15 - Number.parseInt(digit, 16)).toString(16));

const record = (n: number, reviewed: string, outcome: SampleRecord["outcome"] = "ok") =>
  ({ schema: 1, commit: sha(n), drawn: "2026-12-14", reviewed, outcome }) as const;

const changes = [
  change(1, "2026-12-13"),
  change(2, "2026-12-14"),
  change(3, "2026-12-17"),
  change(4, "2026-12-20"),
  change(5, "2026-12-21"),
];

const draw = (
  samples: readonly SampleRecord[] = [],
  approved: (n: number) => boolean | null = () => false,
) => {
  const result = drawSample({
    changes,
    approved: ({ commit }) => approved(Number.parseInt(commit, 16)),
    samples,
    on: "2026-12-21",
    window: 7,
    sha256: reversed,
  });
  const numbers = (list: readonly { commit: string }[]) =>
    list.map(({ commit }) => Number.parseInt(commit, 16));
  return { order: numbers(result.order), unknown: numbers(result.unknown) };
};

describe("the draw of a day", () => {
  it("takes the whole days before it, in the order of the hash", () => {
    expect(draw()).toEqual({ order: [4, 3, 2], unknown: [] });
  });

  it("never takes an approved change and names one nobody can tell about", () => {
    expect(draw([], (n) => (n === 3 ? true : n === 4 ? null : false))).toEqual({
      order: [2],
      unknown: [4],
    });
  });

  it("does not take a change again that was reviewed before, and keeps today's list as it is", () => {
    expect(draw([record(3, "2026-12-20")]).order).toEqual([4, 2]);
    expect(draw([record(3, "2026-12-21")]).order).toEqual([4, 3, 2]);
  });
});

describe("who approved a change", () => {
  const row = (pr: number | null) => ({ commit: sha(9), pr }) as ChangeRow;
  const pull = (review?: SnapshotPull["review"]) =>
    ({
      number: 9,
      mergedAt: "2026-12-20T10:00:00Z",
      mergeCommit: null,
      ...(review === undefined ? {} : { review }),
    }) as SnapshotPull;
  const facts = { mayWrite: true, onMergedHead: true };
  type Approval = NonNullable<SnapshotPull["review"]>["approvals"][number];
  const given = (submittedAt: string, rest: Partial<Approval> = facts): Approval => ({
    state: "APPROVED",
    submittedAt,
    kind: "diff",
    ...rest,
  });
  const reviewed = (...approvals: Approval[]) => pull({ mergedBy: "human", approvals });
  const BEFORE = "2026-12-20T09:00:00Z";

  it("counts an approval before the merge, on the diff or on the evidence", () => {
    expect(approvedBefore(row(9), [reviewed(given(BEFORE))])).toBe(true);
    const onEvidence = given("2026-12-19T09:00:00Z", { ...facts, kind: "evidence" });
    expect(approvedBefore(row(9), [reviewed(onEvidence)])).toBe(true);
    expect(approvedBefore(row(9), [reviewed(given("2026-12-20T11:00:00Z"))])).toBe(false);
  });

  it("counts no approval by someone who may not write or of an older head", () => {
    const outsider = given(BEFORE, { ...facts, mayWrite: false });
    const older = given(BEFORE, { ...facts, onMergedHead: false });
    expect(approvedBefore(row(9), [reviewed(outsider)])).toBe(false);
    expect(approvedBefore(row(9), [reviewed(older)])).toBe(false);
    expect(approvedBefore(row(9), [reviewed(outsider, older)])).toBe(false);
    expect(approvedBefore(row(9), [reviewed(outsider, older, given(BEFORE))])).toBe(true);
  });

  it("does not know about an approval of an older snapshot, unless another one decides", () => {
    const old = given(BEFORE, {});
    expect(approvedBefore(row(9), [reviewed(old)])).toBeNull();
    expect(approvedBefore(row(9), [reviewed(given(BEFORE, { mayWrite: true }))])).toBeNull();
    expect(approvedBefore(row(9), [reviewed(given(BEFORE, { mayWrite: false }))])).toBe(false);
    expect(approvedBefore(row(9), [reviewed(old, given(BEFORE))])).toBe(true);
    expect(approvedBefore(row(9), [reviewed()])).toBe(false);
  });

  it("knows a direct push has none, and says when the snapshot does not know", () => {
    expect(approvedBefore(row(null), [])).toBe(false);
    expect(approvedBefore(row(9), [])).toBeNull();
    expect(approvedBefore(row(9), [pull()])).toBeNull();
  });
});

describe("the record of the outcomes", () => {
  it("reads back what it writes, with or without a final newline", () => {
    const records = [record(1, "2026-12-15"), record(2, "2026-12-16", "finding")];
    const text = records.map(serializeSample).join("");
    expect(parseSamples(text)).toEqual(records);
    expect(parseSamples(text.trimEnd())).toEqual(records);
    expect(parseSamples("")).toEqual([]);
  });

  it("refuses a second outcome, an unknown key, a review before the draw and broken JSON", () => {
    const line = serializeSample(record(1, "2026-12-15"));
    const early = serializeSample(record(2, "2026-12-13"));
    const noisy = `${JSON.stringify({ ...record(3, "2026-12-15"), login: "ada" })}\n`;
    let issues: readonly string[] = [];
    try {
      parseSamples(`${line}${line}${early}${noisy}{\n`);
    } catch (error) {
      if (!(error instanceof SampleError)) throw error;
      issues = error.issues;
    }
    expect(issues).toEqual([
      `line 2: commit: a second outcome for ${sha(1)}`,
      "line 3: reviewed: must not be before `drawn`",
      "line 4: login: unknown key",
      "line 5: is not JSON",
    ]);
  });

  it("counts drawn, reviewed and open ones and the share with a finding", () => {
    const records = [record(1, "2026-12-15"), record(2, "2026-12-21", "finding")];
    const sample = [change(2, "2026-12-14"), change(3, "2026-12-17")];
    expect(openSamples(records, sample)).toEqual([sample[1]]);
    expect(sampleStatus(records, sample)).toEqual({
      drawn: 3,
      reviewed: 2,
      open: 1,
      findings: 1,
      findingShare: 0.5,
    });
    expect(sampleStatus([], sample).findingShare).toBeNull();
  });
});
