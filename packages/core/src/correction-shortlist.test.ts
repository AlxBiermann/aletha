import { describe, expect, it } from "vitest";
import { correctionShortlist } from "./index.ts";
import type { Correction, CorrectionCandidate } from "./index.ts";

function entry(name: string, note: string, source = name): Correction {
  return { class: name, note, source, date: "2026-01-01", rule: null };
}

it("eligible class examples keep singleton, enforced and same-incident notes only", () => {
  const pr = "https://github.com/acme/widgets/pull/42";
  const queue = Object.freeze([
    entry("2", "Only example"),
    entry("constructor", "alpha", `${pr}#discussion_r1`),
    { ...entry("10", "Enforced"), rule: "gate:lint" },
    entry("constructor", "Zeta", `${pr}#discussion_r2`),
    entry("constructor", "alpha", "another-source"),
  ]);
  const expected: CorrectionCandidate[] = [
    { class: "10", notes: ["Enforced"] },
    { class: "2", notes: ["Only example"] },
    { class: "constructor", notes: ["Zeta", "alpha", "alpha"] },
  ];
  expect(correctionShortlist("new mistake", queue)).toStrictEqual(expected);
  expect(correctionShortlist("new mistake", [...queue].reverse())).toStrictEqual(expected);
});

describe("exclude nonclasses", () => {
  it("offers no substitute for an empty queue", () => {
    expect(correctionShortlist("new mistake", [])).toStrictEqual([]);
  });

  it.each(["unclassified", "dismissed", "revert", "workaround-comment"])(
    "omits %s both alone and alongside a real class",
    (name) => {
      const signal = entry(name, "private signal");
      expect(correctionShortlist("private signal", [signal])).toStrictEqual([]);
      const mixed = [signal, entry("real", "example")];
      expect(correctionShortlist("private signal", mixed)).toStrictEqual([
        { class: "real", notes: ["example"] },
      ]);
    },
  );
});

// Leave one place at the cutoff. Padded suffixes put the examples in code-unit order.
function examples(note: string): Correction[] {
  return Array.from({ length: 254 }, (_, i) => entry(`case-${String(i).padStart(3, "0")}`, note));
}

describe("choice limit", () => {
  const base = examples("plain");
  const queue = [...base, entry("y-last", "excluded note"), entry("case-000", "Extra")];
  const retained = base.map(({ class: name, note }) => ({
    class: name,
    notes: name === "case-000" ? ["Extra", note] : [note],
  }));

  it("keeps all 255 names even with 256 rows", () => {
    const expected = [...retained, { class: "y-last", notes: ["excluded note"] }];
    expect(correctionShortlist("new issue", queue)).toStrictEqual(expected);
    expect(correctionShortlist("new issue", [...queue].reverse())).toStrictEqual(expected);
  });

  it("at 256 names drops the last irrelevant class, not a row or the best match", () => {
    const entries = [...queue, entry("z-last", "new issue")];
    const expected = [...retained, { class: "z-last", notes: ["new issue"] }];
    const result = correctionShortlist("new issue", entries);
    expect(result).toStrictEqual(expected);
    expect(result.flatMap(({ notes }) => notes)).not.toContain("excluded note");
    expect(correctionShortlist("new issue", [...entries].reverse())).toStrictEqual(expected);
  });
});

describe("shortlist ranking", () => {
  it("counts distinct matches across name and notes, not repetitions in either input", () => {
    const queue = [
      ...examples("lock stale"),
      entry("y-lock", "lock LOCK lock"),
      entry("y-lock", "lock"),
      entry("z-lock", "Stale!"),
    ];
    const result = correctionShortlist("LOCK,lock...lock_STALE", queue);
    expect(result.at(-1)).toStrictEqual({ class: "z-lock", notes: ["Stale!"] });
    expect(result.map((candidate) => candidate.class)).not.toContain("y-lock");
  });

  it("combines matches from separate notes but ignores parts of words", () => {
    const queue = [
      ...examples("race condition"),
      entry("y", "trace condition"),
      entry("z", "race"),
      entry("z", "condition"),
    ];
    const result = correctionShortlist("race condition", queue);
    expect(result.at(-1)).toStrictEqual({ class: "z", notes: ["condition", "race"] });
  });

  it.each([
    ["ÉCHEC—東京", "échec, 東京", "échec"],
    ["Ошибка/٤٢", "ошибка: ٤٢", "ошибка"],
    ["123!Ⅻ", "123 + ⅻ", "123"],
  ])("matches Unicode letters and numbers in %s", (query, both, one) => {
    const queue = [...examples(both), entry("y-one", one), entry("z-both", both)];
    expect(correctionShortlist(query, queue).at(-1)?.class).toBe("z-both");
  });

  it("uses name order for zero overlap, ignoring date, source, rule and input position", () => {
    const later = { ...entry("z", "other", "review"), rule: "gate:lint", date: "2030-01-01" };
    const queue = [later, ...examples("plain"), entry("y", "earlier")];
    const result = correctionShortlist("2030 review lint", queue);
    expect(result.at(-1)).toStrictEqual({ class: "y", notes: ["earlier"] });
    expect(correctionShortlist("2030 review lint", [...queue].reverse())).toStrictEqual(result);
  });
});
