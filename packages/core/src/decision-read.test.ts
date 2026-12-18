import { describe, expect, it } from "vitest";
import { type DecisionAnswer, readChoice, readNoul } from "./index.ts";

describe("Noul cutoffs", () => {
  it.each<[number, string]>([
    [0, "no"],
    [0.3 - Number.EPSILON, "no"],
    [0.3, "unsure"],
    [0.5, "unsure"],
    [0.7, "unsure"],
    [0.7 + Number.EPSILON, "yes"],
    [1, "yes"],
  ])("reads %s as %s", (p, expected) => {
    expect(readNoul(p)).toBe(expected);
  });

  it("moves the lower cutoff without moving the upper one", () => {
    expect(readNoul(0.35, 0.4)).toBe("no");
    expect(readNoul(0.4, 0.4)).toBe("unsure");
    expect(readNoul(0.7, 0.4)).toBe("unsure");
  });

  it("moves the upper cutoff without moving the lower one", () => {
    expect(readNoul(0.3, undefined, 0.6)).toBe("unsure");
    expect(readNoul(0.6, undefined, 0.6)).toBe("unsure");
    expect(readNoul(0.65, undefined, 0.6)).toBe("yes");
  });

  it("can widen both sides by different amounts", () => {
    expect(readNoul(0.2, 0.2, 0.85)).toBe("unsure");
    expect(readNoul(0.85, 0.2, 0.85)).toBe("unsure");
    expect(readNoul(0.86, 0.2, 0.85)).toBe("yes");
  });
});

function choice(air: number, confidence: number) {
  return {
    type: "choice",
    choice: "air",
    probabilities: { ground: 1 - air, air },
    confidence,
  } satisfies DecisionAnswer;
}

describe("selected probability", () => {
  const yes: DecisionAnswer = { type: "noul", noul: 0.8 };

  it("includes the default minimum and ignores confidence in both directions", () => {
    expect(readChoice(choice(0.7, 0.01), yes)).toBe("air");
    expect(readChoice(choice(0.7 - Number.EPSILON, 0.99), yes)).toBeNull();
  });

  it.each([0.4, 0.9])("checks only the selected option against a custom minimum of %s", (min) => {
    expect(readChoice(choice(min, 0.01), yes, min)).toBe("air");
    expect(readChoice(choice(min - Number.EPSILON, 0.99), yes, min)).toBeNull();
  });
});

describe("companion veto", () => {
  const certain = choice(0.999, 0.999);

  it.each([0.1, 0.5, 0.7])("rejects a near-certain choice when the companion is %s", (noul) => {
    expect(readChoice(certain, { type: "noul", noul })).toBeNull();
  });

  it("accepts the same choice just above the companion cutoff", () => {
    expect(readChoice(certain, { type: "noul", noul: 0.7 + Number.EPSILON })).toBe("air");
  });
});
