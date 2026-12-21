import { describe, expect, it } from "vitest";
import { buildScreeningBatches } from "./correction-screen-request.ts";
import type { ScreeningBatch } from "./correction-screen-request.ts";
import {
  SCREENING_CALIBRATION,
  ScreeningBandError,
  calibrateScreening,
  readScreeningBatch,
} from "./correction-screen-result.ts";
import type { ScreeningCalibration, ScreeningEvidence } from "./correction-screen-result.ts";
import type { Correction } from "./correction.ts";
import type { DecisionAnswer, DecisionResult } from "./decision.ts";

// Injected bands with made-up evidence exercise the interpreter; they are no calibration.
const MODEL = "kev-1.0";
const BANDS = { noBelow: 0.05, yesAbove: 0.95 };
const COUNTS = { corrections: 4, others: 9, clearNoMisses: 0, acted: 3 };
const EVIDENCE: ScreeningEvidence = {
  origin: "recorded",
  approval: "a test control",
  model: MODEL,
  reviews: COUNTS,
  lines: COUNTS,
};
const INJECTED = calibrateScreening(BANDS, EVIDENCE);

const row = (source: string, note: string): Correction => ({
  date: "2026-12-01",
  class: "unclassified",
  source,
  note,
  rule: null,
});
const review = (n: number) => `https://github.com/acme/widgets/pull/8#discussion_r${String(n)}`;
const line = (n: number) => `${"a".repeat(40)}:src/a.ts:${String(n)}`;
const range = (count: number) => Array.from({ length: count }, (_, i) => i + 1);

/** The two batches of `count` untagged comments of one commit and `count` review starts. */
function batches(count: number): { lines: ScreeningBatch; reviews: ScreeningBatch } {
  const signals = range(count).map((n) =>
    row(review(n), `review comment: on agent PR #8 at src/a.ts:${String(n)}`),
  );
  const { batches: built } = buildScreeningBatches({
    queued: [],
    signals,
    commits: [
      {
        sha: "a".repeat(40),
        date: "2026-12-01",
        candidates: range(count).map((n) => ({
          text: `Comment ${String(n)}`,
          identity: {
            sha: "a".repeat(40),
            date: "2026-12-01",
            path: "src/a.ts",
            line: n,
            source: line(n),
          },
          row: row(line(n), `workaround comment: comment added in src/a.ts:${String(n)}`),
        })),
      },
    ],
    pulls: [
      {
        number: 8,
        reviews: range(count).map((n) => ({
          source: review(n),
          date: "2026-12-01",
          path: "src/a.ts",
          line: n,
          body: `Review ${String(n)}`,
          diffHunk: "@@ -1 +1 @@",
        })),
      },
    ],
  });
  const [lines, reviews] = built;
  if (lines === undefined || reviews === undefined) throw new Error("expected two batches");
  return { lines, reviews };
}

const noul = (p: number): DecisionAnswer => ({ type: "noul", noul: p });
/** A reply with `values` for q1, q2, …, its answers in reverse order. */
const reply = (values: readonly number[], model = MODEL): DecisionResult => ({
  model,
  answers: Object.fromEntries(
    values.map((p, i) => [`q${String(i + 1)}`, noul(p)] as const).reverse(),
  ),
  inputTokens: 1,
});

const EDGES = [0, 0.05 - 1e-12, 0.05, 0.05 + 1e-12, 0.5, 0.95 - 1e-12, 0.95, 0.95 + 1e-12, 1];
const NOTHING = { omissions: [], additions: [] };

describe("not calibrated", () => {
  it("is the shipped state and changes nothing, however sure the model is", () => {
    expect(SCREENING_CALIBRATION).toEqual({ calibrated: false });
    const { lines, reviews } = batches(EDGES.length);
    for (const batch of [lines, reviews]) {
      expect(readScreeningBatch(batch, reply(EDGES))).toEqual(NOTHING);
      expect(readScreeningBatch(batch, reply(EDGES.map(() => 0)))).toEqual(NOTHING);
      expect(readScreeningBatch(batch, reply(EDGES.map(() => 1)))).toEqual(NOTHING);
    }
  });
});

describe("unsupported bands", () => {
  const having = (change: Partial<ScreeningEvidence>) => ({ ...EVIDENCE, ...change });
  it.each<[string, typeof BANDS, ScreeningEvidence, string]>([
    [
      "synthetic answers",
      BANDS,
      having({ origin: "synthetic" }),
      "synthetic answers are no evidence",
    ],
    ["proxies", BANDS, having({ origin: "proxy" }), "proxy answers are no evidence"],
    ["no approval", BANDS, having({ approval: " " }), "the recordings are not approved"],
    ["a moving alias", BANDS, having({ model: "kev-latest" }), "names no fixed model version"],
    [
      "a missed correction",
      BANDS,
      having({ reviews: { ...COUNTS, clearNoMisses: 1 } }),
      "reviews: 1 correction(s) answered no",
    ],
    [
      "no correction",
      BANDS,
      having({ lines: { ...COUNTS, corrections: 0 } }),
      "lines: no labelled correction",
    ],
    [
      "no other item",
      BANDS,
      having({ reviews: { ...COUNTS, others: 0 } }),
      "reviews: no labelled non-correction",
    ],
    [
      "a band that never acts",
      BANDS,
      having({ lines: { ...COUNTS, acted: 0 } }),
      "lines: the band never acts",
    ],
    [
      "counts that are none",
      BANDS,
      having({ lines: { ...COUNTS, corrections: NaN } }),
      "lines: invalid counts",
    ],
    ["a cutoff of 0", { ...BANDS, noBelow: 0 }, EVIDENCE, "each must lie between 0 and 1"],
    [
      "a cutoff that is no number",
      { ...BANDS, yesAbove: NaN },
      EVIDENCE,
      "each must lie between 0 and 1",
    ],
    ["a moving part", BANDS, having({ model: "kev-latest-1.0" }), "names no fixed model version"],
    ["no version", BANDS, having({ model: "kev-7b" }), "names no fixed model version"],
    [
      "more reviews left out than others",
      BANDS,
      having({ reviews: { ...COUNTS, acted: 10 } }),
      "reviews: counts above the population",
    ],
    [
      "more lines added than labelled",
      BANDS,
      having({ lines: { ...COUNTS, acted: 14 } }),
      "lines: counts above the population",
    ],
    [
      "more misses than corrections",
      BANDS,
      having({ lines: { ...COUNTS, clearNoMisses: 5 } }),
      "lines: counts above the population",
    ],
  ])("%s cannot support a band", (_name, bands, evidence, problem) => {
    expect(() => calibrateScreening(bands, evidence)).toThrow(ScreeningBandError);
    expect(() => calibrateScreening(bands, evidence)).toThrow(problem);
  });
});

describe("supported bands", () => {
  it.each(["kev-1.0", "llama-3", "qwen2.5-coder", "kev_v2", "kev-20261101"])(
    "accept evidence of the fixed version %s",
    (model) => {
      expect(calibrateScreening(BANDS, { ...EVIDENCE, model })).toMatchObject({ model });
    },
  );

  it("come from calibrateScreening only, not from a literal", () => {
    // @ts-expect-error A literal lacks the mark of supported evidence.
    const literal: ScreeningCalibration = { calibrated: true, bands: BANDS, model: MODEL };
    expect(literal).not.toEqual(INJECTED);
  });
});

describe("asymmetric screening bands", () => {
  const { lines, reviews } = batches(EDGES.length);

  it("leaves out a review start strictly below its cutoff only", () => {
    expect(readScreeningBatch(reviews, reply(EDGES), INJECTED)).toEqual({
      omissions: [
        { question: "q1", source: review(1), probability: 0 },
        { question: "q2", source: review(2), probability: 0.05 - 1e-12 },
      ],
      additions: [],
    });
  });

  it("proposes an untagged comment strictly above its cutoff only, as its own row", () => {
    const added = (n: number, probability: number) => ({
      question: `q${String(n)}`,
      source: line(n),
      probability,
      row: row(line(n), `workaround comment: comment added in src/a.ts:${String(n)}`),
    });
    expect(readScreeningBatch(lines, reply(EDGES), INJECTED)).toEqual({
      omissions: [],
      additions: [added(8, 0.95 + 1e-12), added(9, 1)],
    });
  });
});

describe("failed batch is not advice", () => {
  const { lines, reviews } = batches(2);
  const sure = { reviews: reply([0, 0]), lines: reply([1, 1]) };
  const without = ({ answers, ...rest }: DecisionResult) => ({
    ...rest,
    answers: Object.fromEntries(Object.entries(answers).slice(1)),
  });
  const withAnswer = (result: DecisionResult, name: string, answer: DecisionAnswer) => ({
    ...result,
    answers: { ...result.answers, [name]: answer },
  });
  const choice = { type: "choice", choice: "a", confidence: 1, probabilities: { a: 1 } } as const;

  it("the whole replies are advice", () => {
    expect(readScreeningBatch(reviews, sure.reviews, INJECTED).omissions).toHaveLength(2);
    expect(readScreeningBatch(lines, sure.lines, INJECTED).additions).toHaveLength(2);
  });

  it.each<[string, (result: DecisionResult) => Parameters<typeof readScreeningBatch>[1]]>([
    ["a skip", () => ({ skipped: "timeout" })],
    ["no matched reply", () => undefined],
    ["a missing answer", without],
    ["an extra answer", (result) => withAnswer(result, "q3", noul(0))],
    ["a wrong type", (result) => withAnswer(result, "q2", choice)],
    ["another model", (result) => ({ ...result, model: "kev-1.1" })],
  ])("%s changes nothing, also for the answers that are there", (_name, broken) => {
    expect(readScreeningBatch(reviews, broken(sure.reviews), INJECTED)).toEqual(NOTHING);
    expect(readScreeningBatch(lines, broken(sure.lines), INJECTED)).toEqual(NOTHING);
  });
});
