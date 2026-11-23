import { describe, expect, it } from "vitest";
import {
  CorrectionError,
  DISMISSED,
  UNCLASSIFIED,
  awaitingTriage,
  formatCorrectionIssue,
  newCorrections,
  parseCorrection,
  parseCorrectionQueue,
  queueAppendix,
  serializeCorrection,
  unenforcedClasses,
} from "./index.ts";
import type { Correction } from "./index.ts";

// Acceptance and rejection per key, and this repo's queue, are pinned by the shared cases in
// `fixtures/corrections/cases.json` against Stage 0 (`packages/cli/src/correct/correction-cases.test.ts`;
// core stays pure, so it reads no files). This file covers reporting and the pure helpers.
const valid: Correction = {
  date: "2026-11-17",
  class: "missing-evidence",
  source: "https://github.com/AlxBiermann/trellis/pull/1",
  note: "Shipped without a proof run.",
  rule: null,
};

function issuesOf(run: () => unknown): string[] {
  try {
    run();
  } catch (error) {
    if (error instanceof CorrectionError) return error.issues.map(formatCorrectionIssue);
    throw error;
  }
  throw new Error("expected a CorrectionError");
}

describe("parseCorrection", () => {
  it("returns the entry without unknown keys", () => {
    expect(parseCorrection({ ...valid, extra: 1 })).toEqual(valid);
  });

  it("names each invalid key once, without a line", () => {
    expect(issuesOf(() => parseCorrection({ ...valid, class: "A B", note: " " }))).toEqual([
      "class: must be kebab-case (a-z, 0-9, -)",
      "note: must be a non-empty string",
    ]);
    expect(issuesOf(() => parseCorrection([]))).toEqual(["must be a JSON object"]);
  });
});

describe("parseCorrectionQueue", () => {
  it("names the line and key of every problem", () => {
    const text = [JSON.stringify(valid), "", "{nope", JSON.stringify({ ...valid, rule: 1 })].join(
      "\n",
    );
    expect(issuesOf(() => parseCorrectionQueue(text))).toEqual([
      "line 2: empty line; one JSON object per line",
      expect.stringMatching(/^line 3: invalid JSON \(/),
      'line 4: rule: must be null or the enforcer (for example "gate:lint")',
    ]);
  });

  it("P5: names a line equal to an earlier one and the line it repeats", () => {
    const line = JSON.stringify(valid);
    const other = JSON.stringify({
      ...valid,
      source: "https://github.com/AlxBiermann/trellis/pull/2",
    });
    expect(issuesOf(() => parseCorrectionQueue(`${line}\n${other}\n${line}\n`))).toEqual([
      "line 3: duplicate of line 1; delete one of them",
    ]);
    expect(parseCorrectionQueue(`${line}\n${other}\n`)).toEqual([
      valid,
      { ...valid, source: "https://github.com/AlxBiermann/trellis/pull/2" },
    ]);
  });
});

describe("serializeCorrection and queueAppendix", () => {
  it("writes the skill's key order, one line with its newline", () => {
    const shuffled = {
      rule: null,
      note: valid.note,
      source: valid.source,
      class: valid.class,
      date: valid.date,
    };
    expect(serializeCorrection(shuffled)).toBe(
      '{"date":"2026-11-17","class":"missing-evidence","source":"https://github.com/AlxBiermann/trellis/pull/1","note":"Shipped without a proof run.","rule":null}\n',
    );
  });

  it("starts with a newline only when the last line lacks one", () => {
    const line = serializeCorrection(valid);
    expect(queueAppendix("", [valid])).toBe(line);
    expect(queueAppendix("x\n", [valid])).toBe(line);
    expect(queueAppendix("x", [valid, valid])).toBe(`\n${line}${line}`);
    expect(queueAppendix("x", [])).toBe("");
  });
});

describe("newCorrections", () => {
  it("skips sources already queued or seen earlier among the candidates", () => {
    const at = (source: string, note = "n") => ({ ...valid, source, note });
    expect(newCorrections([at("a")], [at("a"), at("b"), at("b", "again"), at("c")])).toEqual([
      at("b"),
      at("c"),
    ]);
  });
});

describe("unenforcedClasses", () => {
  it("lists classes with two or more entries and no rule, most first, then by name", () => {
    const of = (cls: string, rule: string | null = null) => ({ ...valid, class: cls, rule });
    const entries = [of("b"), of("b"), of("a"), of("a"), of("z"), of("z"), of("z")];
    entries.push(of("x"), of("x", "gate:lint"), of("y"));
    expect(unenforcedClasses(entries)).toEqual([
      { class: "z", count: 3 },
      { class: "a", count: 2 },
      { class: "b", count: 2 },
    ]);
  });

  it("never lists the reserved classes, however many entries they have", () => {
    expect([UNCLASSIFIED, DISMISSED]).toEqual(["unclassified", "dismissed"]);
    const of = (cls: string) => ({ ...valid, class: cls });
    const entries = [UNCLASSIFIED, UNCLASSIFIED, UNCLASSIFIED, DISMISSED, DISMISSED, "a", "a"];
    expect(unenforcedClasses(entries.map(of))).toEqual([{ class: "a", count: 2 }]);
  });
});

describe("awaitingTriage", () => {
  it("counts the unclassified entries only", () => {
    const of = (cls: string) => ({ ...valid, class: cls });
    expect(awaitingTriage([])).toBe(0);
    expect(awaitingTriage([UNCLASSIFIED, DISMISSED, "a", UNCLASSIFIED].map(of))).toBe(2);
  });

  it("accepts both reserved classes in a queue line, as Stage 0 does", () => {
    for (const cls of [UNCLASSIFIED, DISMISSED]) {
      expect(parseCorrection({ ...valid, class: cls }).class).toBe(cls);
    }
  });
});
