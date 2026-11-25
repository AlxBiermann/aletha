import { describe, expect, it } from "vitest";
import {
  compareValues,
  isMeasuredRule,
  measureViolations,
  measuredValue,
  valueChanges,
} from "./index.ts";
import type { MeasuredValues } from "./index.ts";

const values = (entries: Record<string, Record<string, number[]>>): MeasuredValues =>
  new Map(Object.entries(entries).map(([file, rules]) => [file, new Map(Object.entries(rules))]));

describe("measuredValue", () => {
  it.each([
    ["complexity", "Function 'run' has a complexity of 13. Maximum allowed is 10.", 13],
    ["complexity", "Arrow function has a complexity of 11. Maximum allowed is 10.", 11],
    ["complexity", "Method 'm' has a complexity of 12. Maximum allowed is 10.", 12],
    ["complexity", "Class static block has a complexity of 14. Maximum allowed is 10.", 14],
    ["complexity", "Class field initializer has a complexity of 15. Maximum allowed is 10.", 15],
    ["max-depth", "Blocks are nested too deeply (5). Maximum allowed is 3.", 5],
    ["max-params", "Function 'f' has too many parameters (6). Maximum allowed is 4.", 6],
    ["max-lines-per-function", "Function 'f' has too many lines (94). Maximum allowed is 60.", 94],
    ["max-lines", "File has too many lines (684). Maximum allowed is 400.", 684],
  ])("measured: reads the value of a %s message (%s)", (rule, message, value) => {
    expect(isMeasuredRule(rule)).toBe(true);
    expect(measuredValue(rule, message)).toBe(value);
  });

  it.each([
    ["complexity", "Function 'run' is too complex."],
    ["complexity", "Function 'run' has a complexity of thirteen. Maximum allowed is 10."],
    ["complexity", "Function 'run' has a complexity of 13."],
    ["complexity", "Function 'run' has a complexity of 0. Maximum allowed is 10."],
    ["max-depth", "Blocks are nested too deeply (5). Maximum allowed is 3. See the docs."],
    ["max-lines", "Function 'f' has too many lines (94). Maximum allowed is 60."],
    ["max-params", "Function 'f' has too many lines (94). Maximum allowed is 60."],
    ["max-lines-per-function", "Blocks are nested too deeply (5). Maximum allowed is 3."],
  ])("measured: a %s message in another wording is unreadable (%s)", (rule, message) => {
    expect(measuredValue(rule, message)).toBeNull();
  });

  it("measured: a rule outside the five has no value, whatever its message says", () => {
    for (const rule of ["eqeqeq", "max-statements", "constructor", "aletha/no-imperative-timers"]) {
      expect(isMeasuredRule(rule)).toBe(false);
      expect(measuredValue(rule, "File has too many lines (684). Maximum allowed is 400.")).toBe(
        null,
      );
    }
  });
});

describe("measureViolations", () => {
  const complexity = (name: string, value: number, line: number) => ({
    ruleId: "complexity",
    message: `Function '${name}' has a complexity of ${String(value)}. Maximum allowed is 10.`,
    line,
  });

  it("measured: lists the values per file and rule, descending, adding up a file listed twice", () => {
    const { values: measured, unreadable } = measureViolations([
      {
        file: "src/a.js",
        messages: [
          complexity("small", 11, 3),
          { ruleId: "eqeqeq", message: "Expected '===' and instead saw '=='.", line: 4 },
          { ruleId: null, message: "Parsing error", line: 1 },
          complexity("large", 14, 30),
        ],
      },
      {
        file: "src/big.js",
        messages: [
          {
            ruleId: "max-lines",
            message: "File has too many lines (684). Maximum allowed is 400.",
          },
        ],
      },
      { file: "src/a.js", messages: [complexity("middle", 12, 60)] },
      { file: "src/clean.js", messages: [] },
    ]);
    expect(unreadable).toEqual([]);
    expect(measured).toEqual(
      values({ "src/a.js": { complexity: [14, 12, 11] }, "src/big.js": { "max-lines": [684] } }),
    );
  });

  it("measured: a message without a readable number is set apart with its file, rule and line", () => {
    const message = "Function 'run' is too complex.";
    const { values: measured, unreadable } = measureViolations([
      { file: "src/a.js", messages: [{ ruleId: "complexity", message, line: 3 }] },
    ]);
    expect(measured.size).toBe(0);
    expect(unreadable).toEqual([{ file: "src/a.js", rule: "complexity", line: 3, message }]);
  });
});

describe("compareValues", () => {
  it("measured: equal lists fit, so a renamed function keeps the list", () => {
    expect(compareValues([13, 11], [13, 11])).toEqual({ fits: true, above: [], below: [] });
  });

  it("measured: a value above the allowed one at its position does not fit", () => {
    expect(compareValues([14, 11], [13, 11])).toEqual({
      fits: false,
      above: [{ current: 14, allowed: 13 }],
      below: [],
    });
  });

  it("measured: the second largest may not grow under the largest", () => {
    expect(compareValues([13, 12], [13, 11]).above).toEqual([{ current: 12, allowed: 11 }]);
  });

  it("measured: a value below the allowed one fits and is reported as below", () => {
    expect(compareValues([12, 11], [13, 11])).toEqual({
      fits: true,
      above: [],
      below: [{ current: 12, allowed: 13 }],
    });
  });

  it("measured: a longer list does not fit although no value is above", () => {
    expect(compareValues([13, 11, 11], [13, 11])).toEqual({ fits: false, above: [], below: [] });
  });

  it("measured: a shorter list is compared over its own length", () => {
    expect(compareValues([12], [13, 11])).toEqual({
      fits: true,
      above: [],
      below: [{ current: 12, allowed: 13 }],
    });
    expect(compareValues([], [13]).fits).toBe(true);
  });
});

describe("valueChanges", () => {
  it("measured: reports grown and shrunk values sorted by file, rule and position", () => {
    const allowed = values({
      "src/b.js": { "max-depth": [5], complexity: [13, 11] },
      "src/a.js": { "max-lines": [684] },
      "src/gone.js": { complexity: [12] },
    });
    const current = values({
      "src/b.js": { complexity: [14, 12], "max-depth": [4] },
      "src/a.js": { "max-lines": [694] },
      "src/new.js": { complexity: [30] },
    });
    expect(valueChanges(current, allowed)).toEqual({
      grown: [
        { file: "src/a.js", rule: "max-lines", current: 694, allowed: 684 },
        { file: "src/b.js", rule: "complexity", current: 14, allowed: 13 },
        { file: "src/b.js", rule: "complexity", current: 12, allowed: 11 },
      ],
      shrunk: [{ file: "src/b.js", rule: "max-depth", current: 4, allowed: 5 }],
    });
  });

  it("measured: an entry only one side holds is a count change, not a value change", () => {
    const one = values({ "src/a.js": { complexity: [30] } });
    expect(valueChanges(one, new Map())).toEqual({ grown: [], shrunk: [] });
    expect(valueChanges(new Map(), one)).toEqual({ grown: [], shrunk: [] });
  });
});
