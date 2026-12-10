import { describe, expect, it } from "vitest";
import { roundsLine } from "./evidence-rounds.ts";
import { changeRounds, changesRoundsLine, roundsCells, roundsText } from "./metrics-rounds.ts";

const at = "2026-12-05T10:00:00Z";

function stop(verdict: "green" | "red" | "handoff", red: string[] = []): string {
  return roundsLine({ schema: 1, at, source: "stop", session: "s1", verdict, red });
}

function prePush(red: string[]): string {
  return roundsLine({ schema: 1, at, source: "pre-push", red });
}

describe("the rounds of a change", () => {
  it("counts red stop rounds, red test runs of either source and hand-overs over every file", () => {
    const first = [
      stop("red", ["lint"]),
      stop("red", ["lint", "test"]),
      stop("handoff", ["typecheck"]),
      stop("green"),
      prePush(["test"]),
      prePush(["format"]),
    ].join("");
    const second = stop("handoff", ["test"]) + stop("red");
    expect(changeRounds([first, second])).toEqual({ stopRed: 5, testRed: 3, handoff: 2 });
  });

  it("a check id that only contains test is no red test run", () => {
    const text = stop("red", ["test-e2e", "contest"]) + prePush(["tests"]);
    expect(changeRounds([text])).toEqual({ stopRed: 1, testRed: 0, handoff: 0 });
  });

  it("counts green-only rounds as zero, not as unmeasured", () => {
    expect(changeRounds([stop("green") + stop("green")])).toEqual({
      stopRed: 0,
      testRed: 0,
      handoff: 0,
    });
  });

  it("no rounds without a line: no file, an empty one, an invalid one", () => {
    expect(changeRounds([])).toBeNull();
    expect(changeRounds(["", "\n"])).toBeNull();
    expect(changeRounds(["not json\n"])).toBeNull();
    const offSchema = `${JSON.stringify({ schema: 1, at, source: "pre-push", red: [] })}\n`;
    expect(changeRounds([offSchema])).toBeNull();
  });

  it("an invalid rounds file counts as none, its valid lines included; a valid one still counts", () => {
    const mixed = `${stop("red", ["test"])}not json\n`;
    expect(changeRounds([mixed])).toBeNull();
    expect(changeRounds([mixed, stop("handoff")])).toEqual({ stopRed: 1, testRed: 0, handoff: 1 });
  });

  it("round cells are empty without rounds and the counts with them", () => {
    expect(roundsCells(null)).toEqual({ stop_red_rounds: "", test_red_runs: "", handoff: "" });
    expect(roundsCells({ stopRed: 0, testRed: 2, handoff: 1 })).toEqual({
      stop_red_rounds: "0",
      test_red_runs: "2",
      handoff: "1",
    });
    expect(roundsText(null)).toBe("");
    expect(roundsText(undefined)).toBe("");
    expect(roundsText({ stopRed: 4, testRed: 2, handoff: 1 })).toBe(" red_rounds=4 test_red=2");
  });

  it("the rounds line sums the changes with rounds, or says rounds are not measured", () => {
    expect(changesRoundsLine([null, null])).toBe(
      "not measured: rounds (no change has a valid rounds file in a passing bundle)",
    );
    expect(changesRoundsLine([])).toBe(
      "not measured: rounds (no change has a valid rounds file in a passing bundle)",
    );
    expect(
      changesRoundsLine([
        { stopRed: 3, testRed: 1, handoff: 1 },
        null,
        { stopRed: 0, testRed: 0, handoff: 0 },
      ]),
    ).toBe("rounds: 2 of 3 changes, 3 red stop rounds, 1 red test runs, 1 hand-overs");
  });
});
