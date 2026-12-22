import { describe, expect, it } from "vitest";
import {
  RatchetInputError,
  UPGRADE_MAX_BYTES,
  parseBaseline,
  parseBaselineUpgrade,
  planBaselineUpgrade,
  serializeBaseline,
} from "./index.ts";

const from = "a".repeat(40);
const blob = "b".repeat(40);
const changes = [{ path: "eslint.config.ratchet.mjs", blob }];
const before = {
  schema: 2,
  counts: { a: { complexity: 3, "max-lines": 1, eqeqeq: 1 }, b: { "ruff/C901": 2 } },
  values: { a: { complexity: [18, 13, 13], "max-lines": [423] } },
};
const base = parseBaseline({ ...before, cleared: ["returning", "history"] });
const first = {
  schema: 2,
  counts: { a: { complexity: 5, "max-lines": 1, "new-rule": 2 } },
  values: { a: { complexity: [20, 18, 13, 13, 11], "max-lines": [419] } },
};
const second = { schema: 2, counts: { a: { returning: 1 }, b: { "ruff/C901": 2 } }, values: {} };
const input = { from, reason: "Tighten the threshold", changes, static: first, exec: second };
const record = { schema: 1, ...input };
const read = (proposal: unknown) => parseBaselineUpgrade(JSON.stringify(proposal), base);

function complexity(values: number[]) {
  return {
    schema: 2,
    counts: { a: { complexity: values.length } },
    values: { a: { complexity: values } },
  };
}

describe("upgrade snapshots", () => {
  it("unions same-file phases, lowers slack and keeps all history except the returning rule", () => {
    const { text } = planBaselineUpgrade(base, before, input);
    expect(JSON.parse(text)).toEqual(record);
    const { target, additions } = parseBaselineUpgrade(text, base);
    expect(JSON.parse(serializeBaseline(target.counts, target.cleared, target.values))).toEqual({
      schema: 2,
      counts: {
        a: { complexity: 5, "max-lines": 1, "new-rule": 2, returning: 1 },
        b: { "ruff/C901": 2 },
      },
      values: first.values,
      cleared: ["eqeqeq", "history"],
    });
    expect(additions).toEqual([
      { file: "a", rule: "complexity", current: 5, allowed: 3, measurements: [20, 11] },
      { file: "a", rule: "new-rule", current: 2, allowed: 0, measurements: [] },
      { file: "a", rule: "returning", current: 1, allowed: 0, measurements: [] },
    ]);
  });

  it("allows a cleared rule alone to return, including in an exec-only run", () => {
    const result = read({ ...record, static: undefined });
    expect(result.additions).toEqual([
      { file: "a", rule: "returning", allowed: 0, current: 1, measurements: [] },
    ]);
    expect(result.target.cleared).toEqual(
      new Set(["eqeqeq", "history", "complexity", "max-lines"]),
    );
  });

  it("accepts a measured decrease by position, and two identical additional violations", () => {
    expect(
      read({ ...record, static: complexity([17, 12]) })
        .target.values?.get("a")
        ?.get("complexity"),
    ).toEqual([17, 12]);
    expect(
      read({ ...record, static: complexity([18, 13, 13, 13, 13]), exec: undefined }).additions[0]
        ?.measurements,
    ).toEqual([13, 13]);
  });

  it.each([
    [18, 14, 12],
    [19, 13],
    [22, 18, 13, 11],
    [16, 13, 13, 10, 9],
  ])("rejects measurement inflation or replacement even with another rise (%i)", (...values) => {
    expect(() => read({ ...record, static: complexity(values) })).toThrow(
      /measured value grew|retain every old measurement/,
    );
  });

  it.each([
    { ...before, counts: { a: before.counts.a } },
    { ...before, counts: { ...before.counts, b: { "ruff/C901": 3 } } },
    { ...before, values: { a: { ...before.values.a, complexity: [18, 13, 12] } } },
    { ...before, values: { a: { ...before.values.a, "max-lines": [424] } } },
  ])("requires every old count and sorted measurement to match the base", (old) => {
    expect(() => planBaselineUpgrade(base, old, input)).toThrow(/--before differs/);
  });

  it("refuses an unmigrated base or an absent old run", () => {
    const old = parseBaseline({ schema: 1, counts: { a: { returning: 1 } } });
    expect(() => planBaselineUpgrade(old, before, input)).toThrow(/schema 2/);
    expect(() => planBaselineUpgrade(base, undefined, input)).toThrow(/--before/);
    expect(() => parseBaselineUpgrade(JSON.stringify(record), old)).toThrow(/schema 2/);
  });

  it.each(
    [
      null,
      [],
      {},
      { schema: 1, counts: {} },
      { schema: 2 },
      { ...first, cleared: ["history"] },
      { ...first, values: {} },
      { ...first, values: { a: { complexity: [11, 12] } } },
      { ...second, counts: { "../outside": { returning: 1 } } },
      { ...second, counts: { a: { r: 0 } } },
      complexity([13, 15]),
      { ...second, command: "lint" },
    ].map((bad) => ({ bad })),
  )("never treats a malformed snapshot as a clean phase", ({ bad }) => {
    expect(() => read({ ...record, static: bad })).toThrow(RatchetInputError);
    expect(() => read({ ...record, exec: bad })).toThrow(RatchetInputError);
    expect(() => planBaselineUpgrade(base, bad, input)).toThrow(RatchetInputError);
  });

  it("refuses collisions even across different files", () => {
    const exec = { ...second, counts: { different: { "new-rule": 1 } } };
    expect(() => read({ ...record, exec })).toThrow(/both static and exec/);
    expect(() => read({ ...record, exec: first })).toThrow(/both static and exec/);
  });

  it("requires a phase and an actual rise of a known rule", () => {
    expect(() => read({ ...record, static: undefined, exec: undefined })).toThrow(
      /at least one phase/,
    );
    for (const counts of [{}, { a: { brandNew: 1 } }, { a: { eqeqeq: 1 } }]) {
      expect(() =>
        read({ ...record, static: { schema: 2, counts, values: {} }, exec: undefined }),
      ).toThrow(/known rule/);
    }
  });

  it.each([
    { schema: 2 },
    { reason: "  \n" },
    { from: "main" },
    { from: "0".repeat(40) },
    { command: "run" },
    { changes: [] },
    { changes: [...changes, ...changes] },
    { changes: [{ path: "uv.lock", blob }, ...changes] },
    { changes: [{ path: "package.json", blob: from.slice(1) }] },
    { changes: [{ path: "package.json", blob: "e".repeat(64) }] },
    { changes: [{ path: "package.json", blob, report: "report.json" }] },
  ])("rejects invalid proposal metadata on read", (patch) => {
    expect(() => read({ ...record, ...patch })).toThrow(RatchetInputError);
  });

  it.each([
    "src/server.ts",
    ".aletha/ratchet",
    ".aletha/ratchet/other.toml",
    ".aletha/gate.json",
    ".aletha/policy.json",
    ".aletha/baseline.json",
    ".aletha/installed.json",
    "lib/package.json",
    "package.json\n",
    "./package.json",
    "PACKAGE.JSON",
    "**/cargo.toml",
    "../Cargo.toml",
    "./Cargo.toml",
    "/Cargo.toml",
    "crates/a/Cargo.lock",
  ])("rejects non-preset path %s on output and input", (path) => {
    const bad = { ...input, changes: [{ path, blob }] };
    expect(() => planBaselineUpgrade(base, before, bad)).toThrow(/config or linter pin/);
    expect(() => read({ schema: 1, ...bad })).toThrow(/config or linter pin/);
  });

  it("includes preset configs, every manifest a preset's glob names, secondary tool inputs, root pins and full SHA-256 ids", () => {
    const paths = [
      ".aletha/ratchet/checkstyle.init.gradle",
      ".aletha/ratchet/checkstyle.xml",
      ".aletha/ratchet/ruff.toml",
      ".aletha/ratchet/spotbugs.init.gradle",
      "Cargo.toml",
      "crates/a/Cargo.toml",
      "go.sum",
      "npm-shrinkwrap.json",
      "package.json",
      "psalm.xml.dist",
      "uv.lock",
    ];
    const edits = paths.map((path) => ({ path, blob: "d".repeat(64) }));
    expect(read({ ...record, from: "c".repeat(64), changes: edits }).changes).toEqual(edits);
  });

  it("bounds the complete record in UTF-8 bytes when reading and printing", () => {
    const text = JSON.stringify(record);
    const exact = text.padEnd(UPGRADE_MAX_BYTES);
    expect(parseBaselineUpgrade(exact, base).from).toBe(from);
    expect(() => parseBaselineUpgrade(`${exact} `, base)).toThrow(/exceeds/);
    const reason = "é".repeat(UPGRADE_MAX_BYTES / 2);
    expect(() => planBaselineUpgrade(base, before, { ...input, reason })).toThrow(/exceeds/);
  });
});
