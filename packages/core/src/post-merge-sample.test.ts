import { describe, expect, it } from "vitest";
import { EVIDENCE_ROOT, changeRows, orderPostMergeSample, readEvidenceSupport } from "./index.ts";
import type {
  AuditedSnapshot,
  BundleFiles,
  ChangeRow,
  EvidenceAuditScore,
  EvidenceAuditSkip,
  LoggedCommit,
  MergedBundle,
  PostMergeSampleInput,
} from "./index.ts";

// K-3's sample order (#1112) through the package entry, over rows `changeRows` builds from an
// in-memory first-parent history and scores `readEvidenceSupport` reads from answers as #1110
// gets them. Digests are fixed hex strings here; the CLI test binds real ones.

const sha = (n: number) => n.toString(16).padStart(40, "0");
const digest = (n: number) => n.toString(16).padStart(64, "d");

/** The records of the history: issue → proof ids. */
const RECORDS: Record<number, readonly string[]> = {
  11: ["P1", "P2"],
  12: ["P1"],
  13: ["P1"],
  14: ["P1", "P2"],
  15: ["P1"],
};

/** A passing bundle of `issue` with one run per proof id, as `git ls-tree` and a blob read give it. */
function bundleFiles(issue: number): BundleFiles {
  const runs = (RECORDS[issue] ?? []).map((id) => ({
    id,
    claim: `claim ${id}`,
    command: "true",
    expectExit: 0,
    exitCode: 0,
    transcript: `${EVIDENCE_ROOT}${String(issue)}/${id}.txt`,
    sourceHash: "a".repeat(64),
  }));
  const names = runs.map(({ id }) => ({ name: `${id}.txt`, isFile: true }));
  return {
    text: JSON.stringify({ schema: 1, issue, runs }),
    entries: [{ name: "evidence.json", isFile: true }, ...names],
  };
}

/** Commit `n` merging PR `100 + n` with the bundles of `issues`; the root when `n` is 0. */
function merged(n: number, issues: readonly number[]): LoggedCommit {
  return {
    sha: sha(n),
    committedAt: `2026-12-${String(10 + n)}T12:00:00Z`,
    parent: n === 0 ? null : sha(n - 1),
    subject: n === 0 ? "root" : `feat: change ${String(n)} (#${String(100 + n)})`,
    body: "",
    changedPaths: issues.map((issue) => `${EVIDENCE_ROOT}${String(issue)}/evidence.json`),
    removedPaths: [],
  };
}

/** Five merged PRs; #103 holds two bundles. #105 has no evidence. */
const HISTORY = [
  merged(0, []),
  merged(1, [11]),
  merged(2, [12]),
  merged(3, [13, 14]),
  merged(4, [15]),
  merged(5, []),
];
const rows: ChangeRow[] = changeRows(HISTORY, (commit, dir) => {
  const at = HISTORY.find((c) => c.sha === commit);
  const named = at?.changedPaths.some((path) => path.startsWith(dir)) ?? false;
  return named ? bundleFiles(Number(/(\d+)\/$/.exec(dir)?.[1])) : null;
});
/** The row of PR `pr`; or a throw, so that no case runs on a missing row. */
function byPr(pr: number): ChangeRow {
  const row = rows.find((r) => r.pr === pr);
  if (row === undefined) throw new Error(`no row of #${String(pr)}`);
  return row;
}

/** Every bundle of every row as read at its merged commit, with digest `issue`. */
const BUNDLES: MergedBundle[] = rows.flatMap((row) =>
  row.evidenceIssues.map((issue) => ({
    commit: row.commit,
    issue,
    digest: digest(issue),
    proofs: RECORDS[issue] ?? [],
  })),
);

/** One answer read as #1110 reads it: an unrounded score, or a skip without a probability. */
function scored(id: string, noul: number): EvidenceAuditScore | EvidenceAuditSkip {
  const answers = { demonstrated: { type: "noul" as const, noul } };
  return readEvidenceSupport(id, { model: "m", answers, inputTokens: 1 });
}

/** The audit of `issue`'s snapshot `at` (default: its merged bytes) with a score per proof. */
function audit(issue: number, scores: Record<string, number | "skip">, at = digest(issue)) {
  const results = Object.entries(scores).map(([id, p]) =>
    p === "skip" ? { id, skipped: "timeout" } : scored(id, p),
  );
  return { issue, commit: sha(90 + issue), digest: at, results, calls: [] };
}

/** #101 at 0.8, #102 at 0.9, #103 at its bundle 14's P2 0.04, #104 at 0.85. */
const AUDITS: AuditedSnapshot[] = [
  audit(11, { P1: 0.95, P2: 0.8 }),
  audit(12, { P1: 0.9 }),
  audit(13, { P1: 0.97 }),
  audit(14, { P1: 0.92, P2: 0.04 }),
  audit(15, { P1: 0.85 }),
];

/** The caller's uniform draw: #102, #101, #105, #103, #104. */
const DRAW = [102, 101, 105, 103, 104].map(byPr);

function order(input: Partial<PostMergeSampleInput<ChangeRow>>) {
  const full = { draw: DRAW, size: 2, bundles: BUNDLES, audits: AUDITS, ...input };
  const before = structuredClone(full);
  const result = orderPostMergeSample(full);
  expect(full).toEqual(before);
  return { sample: result.sample.map((r) => r.pr), order: result.order.map((r) => r.pr) };
}

const DRAWN = [102, 101, 105, 103, 104];

describe("orderPostMergeSample", () => {
  it("puts the weakest proof first among merged changes, the rest by score, unscored in place", () => {
    expect(rows.map((r) => [r.pr, r.evidenceIssues])).toEqual([
      [101, [11]],
      [102, [12]],
      [103, [13, 14]],
      [104, [15]],
      [105, []],
    ]);
    const before = structuredClone({ DRAW, BUNDLES, AUDITS, rows });
    const result = orderPostMergeSample({ draw: DRAW, size: 2, bundles: BUNDLES, audits: AUDITS });
    expect(result.sample.map((r) => r.pr)).toEqual([103, 101]);
    expect(result.order.map((r) => r.pr)).toEqual([103, 101, 105, 104, 102]);
    // The same row objects, each once: a permutation of the draw, nothing excluded.
    expect(new Set(result.order)).toEqual(new Set(DRAW));
    expect(result.order).toHaveLength(DRAW.length);
    expect(result.sample[0]).toBe(byPr(103));
    expect({ DRAW, BUNDLES, AUDITS, rows }).toEqual(before);
    // Without advice #103 sits outside the prefix of two.
    expect(order({ audits: [] }).sample).toEqual([102, 101]);
  });

  it("takes a sample of any size up to the whole order, and refuses a size that is none", () => {
    expect(order({ size: 0 }).sample).toEqual([]);
    expect(order({ size: 9 }).sample).toEqual([103, 101, 105, 104, 102]);
    for (const size of [-1, 1.5, Number.NaN, Infinity]) {
      expect(() => order({ size })).toThrow(RangeError);
    }
  });
});

describe("orderPostMergeSample: ordinary draw fallback", () => {
  it("sorts raw probabilities that print alike, and keeps the draw order of exact ties", () => {
    const close = [
      audit(11, { P1: 0.301 }),
      audit(12, { P1: 0.304 }),
      audit(13, { P1: 0.5 }),
      audit(14, { P1: 0.5 }),
      audit(15, { P1: 0.5 }),
    ];
    expect((0.304).toFixed(2)).toBe((0.301).toFixed(2));
    // #101 below #102 by 0.003; #103 and #104 tie and keep their draw order.
    expect(order({ audits: close }).order).toEqual([101, 102, 105, 103, 104]);
    const ties = [audit(11, { P1: 0.5 }), audit(12, { P1: 0.5 }), audit(15, { P1: 0.2 })];
    // #103 unscored keeps slot 3; #104 leads, then #102 and #101 in draw order.
    expect(order({ audits: ties }).order).toEqual([104, 102, 105, 103, 101]);
  });

  it("keeps an unscored middle slot", () => {
    const lowFirst = [audit(12, { P1: 0.9 }), audit(15, { P1: 0.1 })];
    expect(order({ audits: lowFirst }).order).toEqual([104, 101, 105, 103, 102]);
  });

  it("lets no skipped proof hide another proof's warning", () => {
    const skipped = [audit(12, { P1: 0.6 }), audit(14, { P1: "skip", P2: 0.2 })];
    expect(order({ audits: skipped }).order).toEqual([103, 101, 105, 102, 104]);
  });

  it("returns the exact draw without advice or with only skips", () => {
    const skips = Object.keys(RECORDS).map((issue) => audit(Number(issue), { P1: "skip" }));
    for (const audits of [[], skips]) {
      const result = orderPostMergeSample({ draw: DRAW, size: 3, bundles: BUNDLES, audits });
      expect(result.order).toEqual(DRAW);
      result.order.forEach((row, i) => {
        expect(row).toBe(DRAW[i]);
      });
      expect(result.sample.map((r) => r.pr)).toEqual(DRAWN.slice(0, 3));
    }
    expect(order({ bundles: [] }).order).toEqual(DRAWN);
  });
});

describe("orderPostMergeSample: reject unrelated scores", () => {
  /** Only #104's proof at 0.1 may move it to the front; each case is that score made unusable. */
  const weak = audit(15, { P1: 0.1 });
  const moved = [104, 101, 105, 103, 102];
  const background = [audit(12, { P1: 0.9 })];
  const unmoved = [102, 101, 105, 103, 104];

  it("moves #104 with its own score", () => {
    expect(order({ audits: [...background, weak] }).order).toEqual(moved);
  });

  const cases: [string, AuditedSnapshot[]][] = [
    ["another issue's snapshot", [{ ...weak, issue: 16 }]],
    ["an unknown proof", [audit(15, { P9: 0.1 })]],
    ["a changed transcript under the same change key", [audit(15, { P1: 0.1 }, digest(99))]],
    ["a conflicting duplicate", [weak, audit(15, { P1: 0.95 })]],
    [
      "a conflicting duplicate inside one audit",
      [{ ...weak, results: [...weak.results, scored("P1", 0.7)] }],
    ],
    [
      "a non-finite probability",
      [raw({ id: "P1", support: "not shown", probability: Number.NaN })],
    ],
    ["an infinite probability", [raw({ id: "P1", support: "not shown", probability: -Infinity })]],
    ["a probability below 0", [raw({ id: "P1", support: "not shown", probability: -0.1 })]],
    ["a probability above 1", [raw({ id: "P1", support: "supported", probability: 1.5 })]],
    [
      "a probability that is no number",
      [raw({ id: "P1", support: "not shown", probability: "0.1" })],
    ],
    ["a missing proof id", [raw({ support: "not shown", probability: 0.1 })]],
    ["a malformed issue", [{ ...weak, issue: Number.NaN }]],
    ["an empty digest", [{ ...weak, digest: "" }]],
    ["a result that is no object", [{ ...weak, results: malformed([null, "P1 0.1"]) }]],
    ["an audit without results", malformed([{ issue: 15, digest: digest(15) }])],
    ["an audit that is no object", malformed([null, "audit"])],
  ];

  it.each(cases)("cannot redirect the sample with %s", (_, audits) => {
    expect(order({ audits: [...background, ...audits] }).order).toEqual(unmoved);
  });

  it("cannot redirect the sample by a bundle named twice with other bytes", () => {
    const own = BUNDLES.filter((b) => b.issue === 15);
    expect(own).toHaveLength(1);
    const stale = own.map((b) => ({ ...b, digest: digest(99) }));
    const audits = [...background, weak, audit(15, { P1: 0.1 }, digest(99))];
    expect(order({ bundles: [...BUNDLES, ...stale], audits }).order).toEqual(unmoved);
    // A bundle repeated with the same bytes is one bundle.
    const again = [...BUNDLES, ...own.map((b) => ({ ...b, proofs: [...b.proofs] }))];
    expect(order({ bundles: again, audits: [...background, weak] }).order).toEqual(moved);
  });

  it("cannot redirect the sample by a bundle that is malformed", () => {
    const others = BUNDLES.filter((b) => b.issue !== 15);
    const own = { commit: byPr(104).commit, issue: 15, digest: digest(15) };
    const audits = [...background, weak];
    for (const bad of [{ ...own }, { ...own, proofs: "P1" }, { ...own, proofs: [1] }, null]) {
      const bundles = [...others, ...malformed<MergedBundle>([bad])];
      expect(order({ bundles, audits }).order).toEqual(unmoved);
    }
  });

  it("cannot score a bundle the merged change does not hold", () => {
    const elsewhere = { commit: byPr(101).commit, issue: 15, digest: digest(15), proofs: ["P1"] };
    const bundles = [...BUNDLES.filter((b) => b.issue !== 15), elsewhere];
    expect(order({ bundles, audits: [...background, weak] }).order).toEqual(unmoved);
  });

  it("keeps the scores of identical bytes after a squash gives a new commit", () => {
    // The audit read the ticket branch's commit; the merged commit differs, the digest does not.
    expect(weak.commit).not.toBe(byPr(104).commit);
    expect(order({ audits: [...background, weak] }).order).toEqual(moved);
  });

  /** `values` as the types say they are not: what an untyped caller could hand over. */
  function malformed<T>(values: unknown[]): T[] {
    return values as T[];
  }

  /** An audit of #104's snapshot with one result as given, unchecked by the types. */
  function raw(result: Record<string, unknown>): AuditedSnapshot {
    return { issue: 15, digest: digest(15), results: [result as unknown as EvidenceAuditScore] };
  }
});
