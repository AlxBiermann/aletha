// Table tests of the pure parts of Stage 0's gate runner (`tools/gate/run.mjs`): its argument
// parsing and the report `runGate` renders from stub checks. No test here runs a real check.
import { describe, expect, it } from "vitest";
import { CHECKS, parseArgs, runGate } from "./run.mjs";
import { ROOT } from "../lib/sh.mjs";

const VALID = CHECKS.map((c) => c.id).join(", ");
const DEFAULTS = { phase: null, row: null, root: ROOT, durations: false };

describe("gate runner: arguments", () => {
  // `evidence` is the one check left in the registry since #599, so a list names it twice.
  it.each([
    ["--only a,b", ["--only", "evidence,evidence"], ["evidence", "evidence"]],
    ["--only=a,b", ["--only=evidence,evidence"], ["evidence", "evidence"]],
    [
      "ids with spaces and empty entries",
      ["--only", " evidence , ,evidence,"],
      ["evidence", "evidence"],
    ],
    [
      "a second --only replaces the first",
      ["--only", "evidence,evidence", "--only=evidence"],
      ["evidence"],
    ],
    ["-- before the flags", ["--", "--only", "evidence"], ["evidence"]],
  ])("%s selects those ids", (_, argv, only) => {
    expect(parseArgs(argv)).toEqual({ ...DEFAULTS, only });
  });

  it.each([
    [
      "an unknown id",
      ["--only", "evidence,nope,zap"],
      `unknown check id(s): nope, zap; valid: ${VALID}`,
    ],
    ["--only= without ids", ["--only="], `unknown check id(s): (none given); valid: ${VALID}`],
    ["--only without a value", ["--only"], `unknown check id(s): (none given); valid: ${VALID}`],
  ])("refuses %s in --only, naming the valid ids", (_, argv, error) => {
    expect(parseArgs(argv)).toEqual({ error });
  });

  it.each([
    ["an unknown flag", ["--bogus"], "--bogus"],
    ["a flag that only starts like --only", ["--onlyx", "secrets"], "--onlyx"],
    ["a positional word", ["secrets"], "secrets"],
    ["an unknown flag after a valid one", ["--durations", "--bogus=1"], "--bogus=1"],
  ])("refuses %s with the usage", (_, argv, arg) => {
    const { error } = parseArgs(argv);
    expect(error).toMatch(/; usage: node tools\/gate\/run\.mjs \[--only a,b\] /);
    expect(error?.startsWith(`unknown argument "${arg}"; `)).toBe(true);
  });
});

const pass = (id) => ({ id, fix: null, run: () => ({ status: "pass" }) });
const skip = (id, reason) => ({ id, fix: null, run: () => ({ status: "skip", reason }) });
const fail = (id, output, fix = null) => ({ id, fix, run: () => ({ status: "fail", output }) });
const lines = (count) => Array.from({ length: count }, (_, i) => `l${String(i + 1)}`);
const ESC = String.fromCharCode(27);

describe("gate runner: report", () => {
  it.each([
    [
      "pass and skip: GREEN",
      [pass("a"), skip("b", "nothing to do")],
      ["✔ a", "– b (nothing to do)", "", "gate: GREEN"],
    ],
    [
      "two red checks, in registry order; a fix line only where the check has one",
      [fail("a", "x\n", "fix a"), pass("b"), fail("c", "y")],
      ["✖ a", "✔ b", "✖ c", "", "✖ a", "x", "fix: fix a", "", "✖ c", "y", "", "gate: RED (a, c)"],
    ],
    [
      "a red check without output",
      [fail("a", " \n"), fail("b", undefined)],
      ["✖ a", "✖ b", "", "✖ a", "(no output)", "", "✖ b", "(no output)", "", "gate: RED (a, b)"],
    ],
    [
      "ANSI codes and CRLF line ends stripped from the excerpt",
      [fail("a", `${ESC}[31mred${ESC}[0m\r\nline 2\r\n`)],
      ["✖ a", "", "✖ a", "red", "line 2", "", "gate: RED (a)"],
    ],
    [
      "an excerpt of exactly 40 lines in full",
      [fail("a", lines(40).join("\n"))],
      ["✖ a", "", "✖ a", ...lines(40), "", "gate: RED (a)"],
    ],
    [
      "an excerpt capped at 40 lines, with the count of the rest",
      [fail("a", lines(43).join("\n"), "fix a")],
      [
        "✖ a",
        "",
        "✖ a",
        ...lines(40),
        "… 3 more lines (run the check alone to see all)",
        "fix: fix a",
        "",
        "gate: RED (a)",
      ],
    ],
  ])("%s", (_, checks, report) => {
    const green = report.at(-1) === "gate: GREEN";
    expect(runGate({ checks, root: ROOT })).toEqual({ report: report.join("\n"), green });
  });
});
