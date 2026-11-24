import { describe, expect, it } from "vitest";
import {
  CorrectionError,
  DISMISSED,
  EVIDENCE_ROOT,
  MIN_OCCURRENCES,
  UNCLASSIFIED,
  awaitingTriage,
  distinctOccurrences,
  formatCorrectionIssue,
  isReservedClass,
  newCorrections,
  occurrenceOf,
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

describe("occurrenceOf", () => {
  const sha = "0123456789abcdef0123456789abcdef01234567";
  const sha256 = `${sha}${"89abcdef".repeat(3)}`;
  const gh = "https://github.com/AlxBiermann/trellis";
  it.each([
    [`${gh}/issues/167`, "AlxBiermann/trellis#167"],
    [`${gh}/pull/202`, "AlxBiermann/trellis#202"],
    [`${gh}/pull/202/files`, "AlxBiermann/trellis#202"],
    [`${gh}/pull/202#discussion_r123`, "AlxBiermann/trellis#202"],
    [`${gh}/pull/202#pullrequestreview-456`, "AlxBiermann/trellis#202"],
    [`${gh}/issues/167#issuecomment-789`, "AlxBiermann/trellis#167"],
    [`http://www.github.com/acme/widgets.js/issues/7?x=1`, "acme/widgets.js#7"],
    [`${gh}/blob/${sha}/.trellis/evidence/173/review.json#finding-2`, "AlxBiermann/trellis#173"],
    [`${sha}:.trellis/evidence/173/review.json#finding-1`, "#173"],
    [`${gh}/commit/${sha.toUpperCase()}`, `AlxBiermann/trellis@${sha}`],
    [`${gh}/blob/${sha}/src/app.js#L2`, `AlxBiermann/trellis@${sha}`],
    [sha, `@${sha}`],
    [sha256, `@${sha256}`],
    [`${sha}:src/app.js:2`, `@${sha}`],
    ["abc1234", "abc1234"],
    ["https://gitlab.com/acme/widgets/-/issues/7", "https://gitlab.com/acme/widgets/-/issues/7"],
    ["s1", "s1"],
  ])("%s is the occurrence %s", (source, label) => {
    expect(occurrenceOf(source).label).toBe(label);
  });

  it("compares owner, repository and SHA case-insensitively, the label keeps the source's case", () => {
    const upper = occurrenceOf("https://github.com/AlxBiermann/Trellis/issues/1");
    const lower = occurrenceOf("https://github.com/alxbiermann/trellis/pull/1#discussion_r9");
    expect(upper.key).toBe(lower.key);
    expect(upper.label).toBe("AlxBiermann/Trellis#1");
    expect(occurrenceOf("Foo").key).not.toBe(occurrenceOf("foo").key);
  });
});

describe("former evidence root", () => {
  // A stand-in for a root the evidence lived under before it moved (`.trellis/evidence/` after #449).
  const FORMER = ".former/evidence/";
  const BOTH = [EVIDENCE_ROOT, FORMER];
  const sha = "0123456789abcdef0123456789abcdef01234567";
  const blob = `https://github.com/acme/widgets/blob/${sha}/`;
  const finding = (head: string, root: string) => `${head}${root}10/review.json#finding-1`;
  const entry = (source: string) => ({ ...valid, source });

  it("former evidence root: a finding under a former root and under the current root is one occurrence", () => {
    for (const head of [`${sha}:`, blob]) {
      const former = occurrenceOf(finding(head, FORMER), BOTH);
      expect(former).toEqual(occurrenceOf(finding(head, EVIDENCE_ROOT), BOTH));
      expect(former.label).toBe(head === blob ? "acme/widgets#10" : "#10");
      // Only the current root: the former root's finding is another occurrence.
      const current = occurrenceOf(finding(head, EVIDENCE_ROOT), [EVIDENCE_ROOT]);
      expect(occurrenceOf(finding(head, FORMER), [EVIDENCE_ROOT]).key).not.toBe(current.key);
    }
    expect(occurrenceOf(finding(`${sha}:`, ".other/evidence/"), BOTH).label).toBe(
      finding(`${sha}:`, ".other/evidence/"),
    );
  });

  it("former evidence root: the queue takes a finding under either root as one source, both ways", () => {
    for (const head of [`${sha}:`, blob]) {
      const [former, current] = [entry(finding(head, FORMER)), entry(finding(head, EVIDENCE_ROOT))];
      expect(newCorrections([former], [current], BOTH)).toEqual([]);
      expect(newCorrections([current], [former], BOTH)).toEqual([]);
      expect(newCorrections([], [current, former], BOTH)).toEqual([current]);
      // Only the current root: two sources, queued twice.
      expect(newCorrections([current], [former], [EVIDENCE_ROOT])).toEqual([former]);
    }
  });
});

describe("distinctOccurrences", () => {
  it("counts each issue, pull request, review record ticket or commit once, first label kept", () => {
    const pr = "https://github.com/acme/widgets/pull/3";
    const sha = "f".repeat(40);
    const sources = [
      `${pr}#discussion_r1`,
      `${pr}#pullrequestreview-2`,
      "https://github.com/acme/widgets/issues/3",
      `https://github.com/acme/widgets/commit/${sha}`,
      `https://github.com/acme/widgets/blob/${sha}/a.js#L1`,
      sha,
      `${sha}:a.js:1`,
    ];
    expect(distinctOccurrences(sources).map(({ label }) => label)).toEqual([
      "acme/widgets#3",
      `acme/widgets@${sha}`,
      `@${sha}`,
    ]);
  });

  it("ignores dates and notes: #167 and #200 of one day stay two occurrences", () => {
    const gh = "https://github.com/AlxBiermann/trellis/issues";
    expect(distinctOccurrences([`${gh}/167`, `${gh}/200`])).toHaveLength(MIN_OCCURRENCES);
  });
});

describe("unenforcedClasses", () => {
  const PR = "https://github.com/acme/widgets/pull";
  let n = 0;
  /** An entry of `cls` from its own pull request (`source` to share one). */
  const of = (cls: string, rule: string | null = null, source = `${PR}/${String((n += 1))}`) => ({
    ...valid,
    class: cls,
    rule,
    source,
  });

  it("lists classes with two or more occurrences and no rule, most first, then by name", () => {
    const entries = [of("b"), of("b"), of("a"), of("a"), of("z"), of("z"), of("z")];
    entries.push(of("x"), of("x", "gate:lint"), of("y"));
    expect(unenforcedClasses(entries)).toEqual([
      { class: "z", count: 3 },
      { class: "a", count: 2 },
      { class: "b", count: 2 },
    ]);
  });

  it("counts distinct occurrences, not entries: two comments of one review are one", () => {
    const entries = [
      of("a", null, `${PR}/5#discussion_r1`),
      of("a", null, `${PR}/5#discussion_r2`),
      of("b", null, `${PR}/6#discussion_r1`),
      of("b", null, `${PR}/6#pullrequestreview-3`),
      of("b", null, `${PR}/7`),
    ];
    expect(unenforcedClasses(entries)).toEqual([{ class: "b", count: 2 }]);
  });

  it("never lists the reserved classes, however many entries they have", () => {
    expect([UNCLASSIFIED, DISMISSED]).toEqual(["unclassified", "dismissed"]);
    expect([UNCLASSIFIED, DISMISSED, "a"].map(isReservedClass)).toEqual([true, true, false]);
    const entries = [UNCLASSIFIED, UNCLASSIFIED, UNCLASSIFIED, DISMISSED, DISMISSED, "a", "a"];
    expect(unenforcedClasses(entries.map((cls) => of(cls)))).toEqual([{ class: "a", count: 2 }]);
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
