import { describe, expect, it } from "vitest";
import { GATE_CONFIG_PATH, GateConfigError, parseGateConfig } from "./index.ts";

const lint = { id: "lint", run: "pnpm lint", fix: "pnpm lint --fix" };
const test = { id: "unit-tests", run: "pnpm test" };

function issuesOf(input: unknown): readonly string[] {
  try {
    parseGateConfig(input);
  } catch (error) {
    if (error instanceof GateConfigError) return error.issues;
    throw error;
  }
  throw new Error("expected parseGateConfig to throw");
}

describe("parseGateConfig", () => {
  it("returns the parsed config, checks in file order", () => {
    const config = { schema: 1, checks: [lint, test] };
    expect(parseGateConfig(config)).toEqual(config);
    expect(GATE_CONFIG_PATH).toBe(".trellis/gate.json");
  });

  it("names both indexes of a duplicate id", () => {
    expect(issuesOf({ schema: 1, checks: [lint, test, { ...test, run: "true" }] })).toEqual([
      'checks.2.id: duplicate id "unit-tests", also checks.1.id',
    ]);
  });

  it("refuses an empty checks list", () => {
    expect(issuesOf({ schema: 1, checks: [] })).toEqual(["checks: must list at least one check"]);
  });

  it("refuses unknown keys at the root and in a check", () => {
    expect(issuesOf({ schema: 1, checks: [lint], extra: true })[0]).toMatch(/^\(root\): .*"extra"/);
    expect(issuesOf({ schema: 1, checks: [{ ...lint, timeout: 5 }] })[0]).toMatch(
      /^checks\.0: .*"timeout"/,
    );
  });

  it("names the key path of a missing run and a non-kebab-case id", () => {
    expect(issuesOf({ schema: 1, checks: [lint, { id: "x" }] })[0]).toMatch(/^checks\.1\.run: /);
    expect(issuesOf({ schema: 1, checks: [{ ...lint, id: "Lint_All" }] })).toEqual([
      "checks.0.id: expected a kebab-case id (a-z, 0-9, -)",
    ]);
  });

  it("refuses blank text and NUL bytes in run and fix", () => {
    expect(issuesOf({ schema: 1, checks: [{ ...lint, run: "  " }] })).toEqual([
      "checks.0.run: must not be blank",
    ]);
    expect(issuesOf({ schema: 1, checks: [{ ...lint, fix: "" }] })).toEqual([
      "checks.0.fix: must not be blank",
    ]);
    expect(issuesOf({ schema: 1, checks: [{ ...lint, run: "true\0x" }] })).toEqual([
      "checks.0.run: must not contain a NUL byte",
    ]);
  });

  it("refuses another schema version and a non-object", () => {
    expect(issuesOf({ schema: 2, checks: [lint] })[0]).toMatch(/^schema: /);
    expect(issuesOf([])[0]).toMatch(/^\(root\): /);
  });
});
