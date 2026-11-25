import { describe, expect, it } from "vitest";
import {
  RatchetInputError,
  admitNewRules,
  clearedRules,
  compareCounts,
  countViolations,
  forgottenRules,
  isRepoPath,
  knownRules,
  parseBaseline,
  parseEslintResults,
  serializeBaseline,
} from "./index.ts";
import type { ViolationCounts } from "./index.ts";

function issuesOf(parse: (input: unknown) => unknown, input: unknown): readonly string[] {
  try {
    parse(input);
  } catch (error) {
    if (error instanceof RatchetInputError) return error.issues;
    throw error;
  }
  throw new Error("expected the parser to throw");
}

const counts = (entries: Record<string, Record<string, number>>): ViolationCounts =>
  new Map(Object.entries(entries).map(([file, rules]) => [file, new Map(Object.entries(rules))]));

describe("isRepoPath", () => {
  it.each(["a.ts", "src/a.ts", "src/.hidden/a.ts", "..a/b", "a/..b"])("accepts %s", (path) => {
    expect(isRepoPath(path)).toBe(true);
  });

  it.each(["", "/a.ts", "./a.ts", "../a.ts", "src/../a.ts", "src//a.ts", "src/", "src/."])(
    "rejects %j",
    (path) => {
      expect(isRepoPath(path)).toBe(false);
    },
  );
});

describe("parseBaseline", () => {
  const valid = { schema: 1, counts: { "src/a.ts": { eqeqeq: 2, "@scope/rule": 1 } } };

  it("returns the counts as maps", () => {
    expect(parseBaseline(valid)).toEqual({
      schema: 1,
      counts: counts({ "src/a.ts": { eqeqeq: 2, "@scope/rule": 1 } }),
      cleared: new Set(),
      values: null,
    });
    expect(parseBaseline({ schema: 1, counts: {} }).counts.size).toBe(0);
  });

  it.each([
    ["schema other than 1 or 2", { ...valid, schema: 3 }, "schema: "],
    ["unknown top-level key", { ...valid, extra: true }, "(root): "],
    ["missing counts", { schema: 1 }, "counts: "],
    [
      "path with ..",
      { schema: 1, counts: { "../a.ts": { r: 1 } } },
      'counts."../a.ts": invalid key',
    ],
    ["absolute path", { schema: 1, counts: { "/a.ts": { r: 1 } } }, 'counts."/a.ts": invalid key'],
    ["path with ./", { schema: 1, counts: { "./a.ts": { r: 1 } } }, 'counts."./a.ts": invalid key'],
    ["empty rule id", { schema: 1, counts: { a: { "": 1 } } }, 'counts.a."": invalid key'],
    ["zero count", { schema: 1, counts: { a: { r: 0 } } }, "counts.a.r: expected a positive"],
    ["fractional count", { schema: 1, counts: { a: { r: 1.5 } } }, "counts.a.r: "],
    ["string count", { schema: 1, counts: { a: { r: "1" } } }, "counts.a.r: "],
    ["file without rules", { schema: 1, counts: { a: {} } }, "counts.a: expected at least one"],
  ])("rejects a %s and names its key path", (_name, input, prefix) => {
    const issues = issuesOf(parseBaseline, input);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain(prefix);
  });

  it.each([
    ["file", '{"schema":1,"counts":{"__proto__":{"r":1}}}', "counts.__proto__: unsupported key"],
    ["rule", '{"schema":1,"counts":{"a.ts":{"__proto__":1}}}', 'counts."a.ts".__proto__: unsup'],
  ])("rejects a __proto__ %s key instead of dropping it", (_name, text, prefix) => {
    expect(issuesOf(parseBaseline, JSON.parse(text))).toEqual([expect.stringContaining(prefix)]);
  });

  it("returns the cleared rules as a set", () => {
    const parsed = parseBaseline({ ...valid, cleared: ["prefer-const", "max-lines"] });
    expect(parsed.cleared).toEqual(new Set(["max-lines", "prefer-const"]));
  });

  it.each([
    ["an empty cleared list", { ...valid, cleared: [] }, "cleared: expected at least one rule id"],
    ["an empty cleared rule id", { ...valid, cleared: [""] }, "cleared.0: expected a non-empty"],
    [
      "a cleared rule listed twice",
      { ...valid, cleared: ["r", "s", "r"] },
      "cleared.2: duplicate r",
    ],
    [
      "a cleared rule that still has a count",
      { ...valid, cleared: ["eqeqeq"] },
      "cleared.0: eqeqeq still has a count in src/a.ts; a rule is cleared only when no file has one",
    ],
    ["a cleared list that is no array", { ...valid, cleared: "r" }, "cleared: "],
    [
      "a zero count of a cleared rule (one issue, the zero count)",
      { schema: 1, counts: { "a.ts": { r: 0 } }, cleared: ["r"] },
      'counts."a.ts".r: expected a positive integer',
    ],
  ])("rejects %s and names its key path", (_name, input, issue) => {
    expect(issuesOf(parseBaseline, input)).toEqual([expect.stringContaining(issue)]);
  });
});

describe("parseBaseline, schema 2 (measured values)", () => {
  const measured = {
    schema: 2,
    counts: { "src/a.js": { complexity: 2, eqeqeq: 1 }, "src/big.js": { "max-lines": 1 } },
    values: { "src/a.js": { complexity: [13, 11] }, "src/big.js": { "max-lines": [684] } },
  };

  it("measured: returns the values as maps next to the counts", () => {
    const parsed = parseBaseline(measured);
    expect(parsed.schema).toBe(2);
    expect(parsed.counts.get("src/a.js")?.get("eqeqeq")).toBe(1);
    expect(parsed.values).toEqual(
      new Map([
        ["src/a.js", new Map([["complexity", [13, 11]]])],
        ["src/big.js", new Map([["max-lines", [684]]])],
      ]),
    );
  });

  it("measured: a schema 2 baseline without a measured rule needs no values", () => {
    const parsed = parseBaseline({ schema: 2, counts: { "a.js": { eqeqeq: 1 } }, values: {} });
    expect(parsed.values).toEqual(new Map());
    expect(parseBaseline({ schema: 2, counts: {} }).values).toEqual(new Map());
  });

  it("measured: round-trips through serializeBaseline, values after counts, before cleared", () => {
    const parsed = parseBaseline({ ...measured, cleared: ["prefer-const"] });
    const text = serializeBaseline(parsed.counts, parsed.cleared, parsed.values);
    expect(text).toBe(
      '{\n  "schema": 2,\n  "counts": {\n    "src/a.js": {\n      "complexity": 2,\n' +
        '      "eqeqeq": 1\n    },\n    "src/big.js": {\n      "max-lines": 1\n    }\n  },\n' +
        '  "values": {\n    "src/a.js": {\n      "complexity": [13, 11]\n    },\n' +
        '    "src/big.js": {\n      "max-lines": [684]\n    }\n  },\n' +
        '  "cleared": [\n    "prefer-const"\n  ]\n}\n',
    );
    const again = parseBaseline(JSON.parse(text));
    expect(again).toEqual(parsed);
    expect(serializeBaseline(again.counts, again.cleared, again.values)).toBe(text);
  });

  it("measured: serializes unsorted lists descending and an empty map as {}", () => {
    const text = serializeBaseline(
      counts({ "a.js": { complexity: 3 } }),
      new Set(),
      new Map([["a.js", new Map([["complexity", [11, 14, 12]]])]]),
    );
    expect(text).toContain('"complexity": [14, 12, 11]');
    expect(serializeBaseline(new Map(), new Set(), new Map())).toBe(
      '{\n  "schema": 2,\n  "counts": {},\n  "values": {}\n}\n',
    );
  });

  const withValues = (values: unknown, schema = 2) => ({ ...measured, schema, values });

  it.each([
    [
      "a rule that is not measured",
      withValues({ ...measured.values, "src/a.js": { complexity: [13, 11], eqeqeq: [1] } }),
      'values."src/a.js".eqeqeq: eqeqeq is not a measured rule (complexity, max-depth, max-lines, max-lines-per-function, max-params)',
    ],
    [
      "a list that is not sorted descending",
      withValues({ ...measured.values, "src/a.js": { complexity: [11, 13] } }),
      'values."src/a.js".complexity: expected the values sorted descending',
    ],
    [
      "a zero value",
      withValues({ ...measured.values, "src/a.js": { complexity: [13, 0] } }),
      'values."src/a.js".complexity.1: expected a positive integer',
    ],
    [
      "a fractional value",
      withValues({ ...measured.values, "src/a.js": { complexity: [13.5, 11] } }),
      'values."src/a.js".complexity.0: ',
    ],
    [
      "a list shorter than its count",
      withValues({ ...measured.values, "src/a.js": { complexity: [13] } }),
      'values."src/a.js".complexity: expected 2 value(s), one per count of complexity in this file; found 1',
    ],
    [
      "a list longer than its count",
      withValues({ ...measured.values, "src/big.js": { "max-lines": [684, 500] } }),
      'values."src/big.js"."max-lines": expected 1 value(s)',
    ],
    [
      "a measured entry that has no count",
      withValues({ ...measured.values, "src/new.js": { "max-depth": [5] } }),
      'values."src/new.js"."max-depth": expected 0 value(s), one per count of max-depth in this file; found 1',
    ],
    [
      "an empty list",
      withValues({ ...measured.values, "src/new.js": { "max-depth": [] } }),
      'values."src/new.js"."max-depth": expected at least one value; omit the rule',
    ],
    [
      "a measured rule with a count and no values",
      withValues({ "src/a.js": { complexity: [13, 11] } }),
      'values."src/big.js"."max-lines": max-lines has a count in this file and no measured values',
    ],
    [
      "values in a schema 1 baseline",
      withValues(measured.values, 1),
      "values: a schema 1 baseline holds no measured values; they need schema 2",
    ],
    [
      "a values path with ..",
      withValues({ ...measured.values, "../a.js": { complexity: [13] } }),
      'values."../a.js": invalid key',
    ],
  ])("measured: rejects %s and names its key path", (_name, input, issue) => {
    expect(issuesOf(parseBaseline, input)).toEqual([expect.stringContaining(issue)]);
  });

  it("measured: rejects a __proto__ key under values instead of dropping it", () => {
    const text = '{"schema":2,"counts":{},"values":{"a.js":{"__proto__":[1]}}}';
    expect(issuesOf(parseBaseline, JSON.parse(text))).toContainEqual(
      expect.stringContaining('values."a.js".__proto__: unsupported key'),
    );
  });

  it("measured: a schema 1 baseline with measured rules stays valid and holds no values", () => {
    const parsed = parseBaseline({ schema: 1, counts: measured.counts });
    expect(parsed.schema).toBe(1);
    expect(parsed.values).toBeNull();
    expect(serializeBaseline(parsed.counts, parsed.cleared, parsed.values)).toContain(
      '"schema": 1',
    );
  });
});

describe("serializeBaseline", () => {
  it("sorts files and rules by code unit, drops zeros, and ends with a newline", () => {
    const text = serializeBaseline(
      counts({ "src/b.ts": { z: 1, a: 2 }, "src/B.ts": { r: 1 }, "src/a.ts": { r: 0 } }),
    );
    expect(text).toBe(
      '{\n  "schema": 1,\n  "counts": {\n    "src/B.ts": {\n      "r": 1\n    },\n' +
        '    "src/b.ts": {\n      "a": 2,\n      "z": 1\n    }\n  }\n}\n',
    );
  });

  it("round-trips through parseBaseline", () => {
    const original = counts({ "x/y.ts": { "@ts/rule": 3, eqeqeq: 1 } });
    const text = serializeBaseline(original);
    const parsed = parseBaseline(JSON.parse(text));
    expect(parsed.counts).toEqual(original);
    expect(serializeBaseline(parsed.counts)).toBe(text);
  });

  it("writes cleared rules after the counts, sorted and once, leaving out counted ones", () => {
    const text = serializeBaseline(
      counts({ "a.ts": { r: 1 } }),
      new Set(["z-rule", "r", "a-rule"]),
    );
    expect(text).toBe(
      '{\n  "schema": 1,\n  "counts": {\n    "a.ts": {\n      "r": 1\n    }\n  },\n' +
        '  "cleared": [\n    "a-rule",\n    "z-rule"\n  ]\n}\n',
    );
    const parsed = parseBaseline(JSON.parse(text));
    expect(serializeBaseline(parsed.counts, parsed.cleared)).toBe(text);
  });

  it("writes no cleared key when every cleared rule has a count", () => {
    const plain = serializeBaseline(counts({ "a.ts": { r: 1 } }));
    expect(serializeBaseline(counts({ "a.ts": { r: 1 } }), new Set(["r"]))).toBe(plain);
  });

  it("writes an empty baseline", () => {
    expect(serializeBaseline(new Map())).toBe('{\n  "schema": 1,\n  "counts": {}\n}\n');
  });

  it("orders integer-like keys by code unit too", () => {
    const text = serializeBaseline(counts({ "9": { "2": 1, "10": 1 }, "10": { r: 1 } }));
    expect(text.indexOf('"10": {')).toBeLessThan(text.indexOf('"9": {'));
    expect(text.indexOf('"10": 1')).toBeLessThan(text.indexOf('"2": 1'));
    expect(parseBaseline(JSON.parse(text)).counts.get("9")?.get("10")).toBe(1);
  });
});

describe("parseEslintResults", () => {
  const message = { ruleId: "eqeqeq", severity: 2, message: "m", line: 1, column: 2 };

  it("accepts ESLint's shape and ignores fields it does not need", () => {
    const results = [
      { filePath: "/r/a.ts", messages: [message], errorCount: 1, suppressedMessages: [] },
    ];
    expect(parseEslintResults(results)).toEqual([
      { filePath: "/r/a.ts", messages: [{ ruleId: "eqeqeq", message: "m", line: 1, column: 2 }] },
    ]);
  });

  it.each([
    ["an object", { filePath: "a", messages: [] }, "(root): "],
    ["an empty array", [], "(root): lists no linted file"],
    ["a result without filePath", [{ messages: [] }], "0.filePath: "],
    ["a result without messages", [{ filePath: "a" }], "0.messages: "],
    ["a message without ruleId", [{ filePath: "a", messages: [{ message: "m" }] }], "ruleId"],
    ["an empty ruleId", [{ filePath: "a", messages: [{ ...message, ruleId: "" }] }], "ruleId"],
    ["an empty filePath", [{ filePath: "", messages: [] }], "0.filePath: "],
    [
      "a non-string message",
      [{ filePath: "a", messages: [{ ...message, message: 1 }] }],
      "message",
    ],
    ["a fractional line", [{ filePath: "a", messages: [{ ...message, line: 1.5 }] }], "line"],
    ["a string column", [{ filePath: "a", messages: [{ ...message, column: "2" }] }], "column"],
  ])("rejects %s", (_name, input, text) => {
    expect(issuesOf(parseEslintResults, input).join("\n")).toContain(text);
  });

  it("leaves suppressed messages out, so they are never counted", () => {
    const [result] = parseEslintResults([
      { filePath: "a.ts", messages: [], suppressedMessages: [{ ...message, suppressions: [] }] },
    ]);
    expect(countViolations([{ file: "a.ts", messages: result?.messages ?? [] }]).counts.size).toBe(
      0,
    );
  });
});

describe("countViolations", () => {
  it("counts per file and rule at any severity, adds up repeated files, and sets parse errors apart", () => {
    const m = (ruleId: string | null) => ({ ruleId, message: `msg ${String(ruleId)}`, line: 4 });
    const result = countViolations([
      { file: "a.ts", messages: [m("r1"), m("r1"), m("r2")] },
      { file: "b.ts", messages: [] },
      { file: "a.ts", messages: [m("r1"), m(null)] },
    ]);
    expect(result.counts).toEqual(counts({ "a.ts": { r1: 3, r2: 1 } }));
    expect(result.ruleLess).toEqual([
      { file: "a.ts", line: 4, column: undefined, message: "msg null" },
    ]);
  });
});

describe("compareCounts", () => {
  it("reports grown and shrunk entries, a missing entry counting as 0", () => {
    const current = counts({ "a.ts": { r1: 2, r2: 1 }, "c.ts": { r: 1 } });
    const allowed = counts({ "a.ts": { r1: 1, r3: 2 }, "b.ts": { r: 1 } });
    expect(compareCounts(current, allowed)).toEqual({
      grown: [
        { file: "a.ts", rule: "r1", current: 2, allowed: 1 },
        { file: "a.ts", rule: "r2", current: 1, allowed: 0 },
        { file: "c.ts", rule: "r", current: 1, allowed: 0 },
      ],
      shrunk: [
        { file: "a.ts", rule: "r3", current: 0, allowed: 2 },
        { file: "b.ts", rule: "r", current: 0, allowed: 1 },
      ],
    });
  });

  it("compares two baselines, so a baseline above another one is found", () => {
    const base = parseBaseline({ schema: 1, counts: { "a.ts": { r: 1 } } });
    const raised = parseBaseline({ schema: 1, counts: { "a.ts": { r: 2 } } });
    expect(compareCounts(raised.counts, base.counts).grown).toEqual([
      { file: "a.ts", rule: "r", current: 2, allowed: 1 },
    ]);
    expect(compareCounts(base.counts, base.counts)).toEqual({ grown: [], shrunk: [] });
  });
});

describe("knownRules, clearedRules, forgottenRules (what admit-new-rules may not admit)", () => {
  const baseline = parseBaseline({
    schema: 1,
    counts: { "a.ts": { r1: 1 }, "b.ts": { r2: 2 } },
    cleared: ["r0"],
  });

  it("admit: a rule is known with a count in any file or under cleared", () => {
    expect(knownRules(baseline)).toEqual(new Set(["r0", "r1", "r2"]));
  });

  it("admit: a known rule without a count left stays cleared; a counted one is not cleared", () => {
    expect(clearedRules(baseline, counts({ "b.ts": { r2: 1, r9: 1 } }))).toEqual(
      new Set(["r0", "r1"]),
    );
    expect(clearedRules(baseline, counts({ "c.ts": { r0: 1, r1: 1, r2: 1 } }))).toEqual(new Set());
  });

  it("admit: names the rules the base knows and the branch lost, sorted", () => {
    const branch = { counts: counts({ "b.ts": { r2: 1 } }), cleared: new Set<string>() };
    expect(forgottenRules(baseline, branch)).toEqual(["r0", "r1"]);
    expect(forgottenRules(baseline, baseline)).toEqual([]);
    expect(forgottenRules(branch, baseline)).toEqual([]);
  });
});

describe("admitNewRules", () => {
  const known = new Set(["eqeqeq", "max-lines"]);

  it("admit: sums an unknown rule's counts per rule over its files, sorted by rule id", () => {
    const grown = compareCounts(
      counts({ "a.ts": { z: 2, prefer: 1 }, "b.ts": { z: 1 } }),
      new Map(),
    ).grown;
    expect(admitNewRules(grown, known)).toEqual({
      admitted: [
        { rule: "prefer", count: 1, files: 1 },
        { rule: "z", count: 3, files: 2 },
      ],
      refused: [],
    });
  });

  it("admit: refuses every change of a known rule, also in a file the rule never had", () => {
    const grown = compareCounts(
      counts({ "a.ts": { eqeqeq: 2, prefer: 1 }, "c.ts": { "max-lines": 1 } }),
      counts({ "a.ts": { eqeqeq: 1 } }),
    ).grown;
    expect(admitNewRules(grown, known)).toEqual({
      admitted: [{ rule: "prefer", count: 1, files: 1 }],
      refused: [
        { file: "a.ts", rule: "eqeqeq", current: 2, allowed: 1 },
        { file: "c.ts", rule: "max-lines", current: 1, allowed: 0 },
      ],
    });
  });

  it("admit: nothing grown, nothing admitted", () => {
    expect(admitNewRules([], known)).toEqual({ admitted: [], refused: [] });
  });
});
