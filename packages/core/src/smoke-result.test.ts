import { describe, expect, it } from "vitest";
import {
  SmokeResultError,
  combinedVerdict,
  mainLineStatus,
  parseMainLineState,
  parseSmokeResult,
  smokeVerdict,
} from "./index.ts";
import type { SmokeResult } from "./index.ts";

const result: SmokeResult = {
  schema: 1,
  run: "9.1",
  commit: "a".repeat(40),
  redSince: "2026-12-22T09:00:00.000Z",
  steps: [
    { id: "gate:unit-tests", runs: ["pass"] },
    { id: "drive:check-out", runs: ["fail", "fail"] },
  ],
};
const issuesOf = (input: unknown) => {
  try {
    parseSmokeResult(input);
  } catch (error) {
    if (error instanceof SmokeResultError) return error.issues;
    throw error;
  }
  return [];
};
const verdictOf = (...runs: SmokeResult["steps"][number]["runs"][]) =>
  smokeVerdict({
    steps: runs.map((outcomes, index) => ({ id: `drive:${String(index)}`, runs: outcomes })),
  });

describe("the result file", () => {
  it("is taken as written", () => {
    expect(parseSmokeResult(result)).toEqual(result);
  });

  it.each<[string, object, RegExp]>([
    ["an unknown key", { note: "::error::x" }, /^note: unknown key/],
    ["free text as a step", { steps: [{ id: "drive:a\nb", runs: ["pass"] }] }, /^steps\.0\.id/],
    ["a step twice", { steps: [result.steps[1], result.steps[1]] }, /^steps: names a step twice/],
    [
      "a second run after a pass",
      { steps: [{ id: "gate:test", runs: ["pass", "fail"] }] },
      /^steps\.0\.runs: a second run/,
    ],
    ["a red time without a failure", { steps: [result.steps[0]] }, /^redSince: set exactly/],
    ["a failure without its time", { redSince: null }, /^redSince: set exactly/],
    ["a short commit", { commit: "abc" }, /^commit/],
    ["501 steps", { steps: Array.from({ length: 501 }, () => result.steps[0]) }, /^steps/],
  ])("is refused with %s", (_name, change, issue) => {
    expect(issuesOf({ ...result, ...change })[0]).toMatch(issue);
  });
});

describe("the verdict", () => {
  it("is red only for a step that failed twice, which it names", () => {
    expect(smokeVerdict(result)).toEqual({ verdict: "red", failed: ["drive:check-out"] });
    expect(verdictOf(["unmeasured"], ["fail", "fail"]).verdict).toBe("red");
  });

  it("is a flake for one that passed the second time, and unmeasured for one that was cut off", () => {
    expect(verdictOf(["fail", "pass"], ["pass"]).verdict).toBe("flaky");
    expect(verdictOf(["fail", "unmeasured"], ["pass"]).verdict).toBe("unmeasured");
    expect(verdictOf(["pass"], ["unmeasured"]).verdict).toBe("unmeasured");
  });

  it("is not green when nothing was measured", () => {
    expect(verdictOf().verdict).toBe("unmeasured");
    expect(verdictOf(["pass"]).verdict).toBe("green");
  });
});

describe("the runs of one commit", () => {
  const VERDICTS = ["green", "flaky", "red", "unmeasured"] as const;
  /** Records `runs` one after the other, as the commit status does. */
  const recorded = (...runs: (typeof VERDICTS)[number][]) =>
    runs.reduce<ReturnType<typeof parseMainLineState>>(
      (before, run) =>
        parseMainLineState({ statuses: [mainLineStatus(combinedVerdict(before, run))] }),
      "unknown",
    );

  it("are a flake with any green and any red one, in any order and for good", () => {
    for (const one of VERDICTS) {
      for (const two of VERDICTS) {
        for (const three of VERDICTS) {
          const runs = [one, two, three];
          const measured = new Set(runs.filter((run) => run !== "unmeasured"));
          const [only = "unknown", ...more] = measured;
          expect([...runs, recorded(...runs)]).toEqual([...runs, more.length > 0 ? "flaky" : only]);
        }
      }
    }
  });
});
