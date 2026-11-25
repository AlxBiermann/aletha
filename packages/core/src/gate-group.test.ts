import { describe, expect, it } from "vitest";
import {
  GATE_GROUPS,
  GateConfigError,
  gateGroupName,
  groupConclusion,
  parseGateConfig,
} from "./index.ts";

const ON_EXEC =
  "only on a static check; the job that publishes the groups never runs the judged tree's code";

function issuesOf(checks: unknown[]): readonly string[] {
  try {
    parseGateConfig({ schema: 1, checks });
  } catch (error) {
    if (error instanceof GateConfigError) return error.issues;
    throw error;
  }
  throw new Error("expected parseGateConfig to throw");
}

describe("the group key of a gate check", () => {
  it("names the three groups in their published order", () => {
    expect(GATE_GROUPS).toEqual(["guardrails", "evidence", "feature-map"]);
    expect(GATE_GROUPS.map(gateGroupName)).toEqual([
      "aletha/guardrails",
      "aletha/evidence",
      "aletha/feature-map",
    ]);
  });

  it("is kept on a static run check and on a built-in, and absent where not given", () => {
    const checks = [
      { id: "lint", run: "pnpm lint", phase: "static", group: "guardrails" },
      { id: "maps", use: "aletha/map-lint", group: "feature-map" },
      { id: "proofs", run: "true", phase: "static", group: "evidence" },
      { id: "format", run: "true", phase: "static" },
    ];
    const parsed = parseGateConfig({ schema: 1, checks }).checks;
    expect(parsed.map((check) => check.group)).toEqual([
      "guardrails",
      "feature-map",
      "evidence",
      undefined,
    ]);
    expect(parsed[3]).not.toHaveProperty("group");
  });

  it.each([["security"], [""], ["Guardrails"], ["aletha/guardrails"], [1], [null], [["evidence"]]])(
    "refuses the value %j at its key path",
    (group) => {
      expect(issuesOf([{ id: "lint", run: "true", phase: "static", group }])).toEqual([
        "checks.0.group: must be one of guardrails, evidence, feature-map",
      ]);
    },
  );

  it("refuses a group on a run check without a phase, which is exec", () => {
    expect(
      issuesOf([
        { id: "lint", run: "true", phase: "static", group: "guardrails" },
        { id: "test", run: "pnpm test", group: "guardrails" },
      ]),
    ).toEqual([`checks.1.group: ${ON_EXEC}`]);
  });

  it("refuses a group on a run check that says exec", () => {
    expect(issuesOf([{ id: "test", run: "pnpm test", phase: "exec", group: "evidence" }])).toEqual([
      `checks.0.group: ${ON_EXEC}`,
    ]);
  });

  it("refuses each group of an invalid config by its own index", () => {
    expect(
      issuesOf([
        { id: "lint", run: "true", phase: "static", group: "security" },
        { id: "test", run: "true", group: "guardrails" },
      ]),
    ).toEqual([
      "checks.0.group: must be one of guardrails, evidence, feature-map",
      `checks.1.group: ${ON_EXEC}`,
    ]);
  });
});

describe("groupConclusion", () => {
  it("is neutral for a group without checks", () => {
    expect(groupConclusion([])).toBe("neutral");
  });

  it("is success only when every check ran green", () => {
    expect(groupConclusion(["pass"])).toBe("success");
    expect(groupConclusion(["pass", "pass"])).toBe("success");
  });

  it.each([
    ["a red check", ["pass", "fail"] as const],
    ["a check the run did not select", ["pass", undefined] as const],
    ["a check --changed skipped", ["pass", "skip"] as const],
    ["only unselected checks", [undefined] as const],
  ])("is failure with %s", (_label, members) => {
    expect(groupConclusion(members)).toBe("failure");
  });
});
