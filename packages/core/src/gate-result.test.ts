import { describe, expect, it } from "vitest";
import { GateResultError, buildGateResult, parseGateConfig, parseGateResult } from "./index.ts";
import type { CheckOutcome, GateResult } from "./index.ts";

const HEAD = "0123456789abcdef0123456789abcdef01234567";
const CONFIG = { path: ".aletha/gate.json", sha256: "ab".repeat(32) };

/** `format` in no group, `lint` and `ratchet` in guardrails, `proofs` in evidence; none in feature-map. */
const CHECKS = parseGateConfig({
  schema: 1,
  checks: [
    { id: "format", run: "true", phase: "static" },
    { id: "lint", run: "true", phase: "static", group: "guardrails" },
    { id: "ratchet", run: "true", phase: "static", group: "guardrails" },
    { id: "proofs", run: "true", phase: "static", group: "evidence" },
  ],
}).checks;

const pass = (id: string): CheckOutcome => ({ id, status: "pass", seconds: 0.5 });
const RED: CheckOutcome = {
  id: "proofs",
  status: "fail",
  seconds: 1.25,
  lines: ["P1: stale", "fix: run the proofs again"],
};

function build(outcomes: readonly CheckOutcome[]): GateResult {
  return buildGateResult({ head: HEAD, config: CONFIG, checks: CHECKS, outcomes });
}

/** The full run: everything green but `proofs`. */
const FULL = build([pass("format"), pass("lint"), pass("ratchet"), RED]);

function conclusions(outcomes: readonly CheckOutcome[]): string[] {
  return build(outcomes).groups.map((group) => `${group.name}=${group.conclusion}`);
}

/** A deep copy of the full run's file content with `change` applied. */
function changed(change: (file: GateResult) => void): unknown {
  const file = structuredClone(FULL);
  change(file);
  return file;
}

function issuesOf(input: unknown): readonly string[] {
  try {
    parseGateResult(input);
  } catch (error) {
    if (error instanceof GateResultError) return error.issues;
    throw error;
  }
  throw new Error("expected parseGateResult to throw");
}

describe("buildGateResult", () => {
  it("records the judged commit, the config, the verdict, each check and the three groups", () => {
    expect(FULL).toEqual({
      schema: 1,
      head: HEAD,
      config: CONFIG,
      green: false,
      checks: [
        { id: "format", status: "pass", seconds: 0.5 },
        { id: "lint", status: "pass", seconds: 0.5, group: "guardrails" },
        { id: "ratchet", status: "pass", seconds: 0.5, group: "guardrails" },
        {
          id: "proofs",
          status: "fail",
          seconds: 1.25,
          group: "evidence",
          lines: ["P1: stale", "fix: run the proofs again"],
        },
      ],
      groups: [
        {
          group: "guardrails",
          name: "aletha/guardrails",
          conclusion: "success",
          checks: ["lint", "ratchet"],
          missing: [],
        },
        {
          group: "evidence",
          name: "aletha/evidence",
          conclusion: "failure",
          checks: ["proofs"],
          missing: [],
        },
        {
          group: "feature-map",
          name: "aletha/feature-map",
          conclusion: "failure",
          checks: [],
          missing: [],
        },
      ],
    });
  });

  it("writes the keys in the documented order", () => {
    expect(Object.keys(FULL)).toEqual(["schema", "head", "config", "green", "checks", "groups"]);
    expect(Object.keys(FULL.checks[3] ?? {})).toEqual([
      "id",
      "status",
      "seconds",
      "group",
      "lines",
    ]);
    expect(Object.keys(FULL.groups[0] ?? {})).toEqual([
      "group",
      "name",
      "conclusion",
      "checks",
      "missing",
    ]);
    const skipped = build([{ id: "lint", status: "skip", seconds: 0, reason: "no changed files" }]);
    expect(Object.keys(skipped.checks[0] ?? {})).toEqual([
      "id",
      "status",
      "seconds",
      "group",
      "reason",
    ]);
  });

  it("makes a group red whose check the run did not select, although the gate is green", () => {
    const result = build([pass("lint")]);
    expect(result.green).toBe(true);
    expect(result.groups[0]).toEqual({
      group: "guardrails",
      name: "aletha/guardrails",
      conclusion: "failure",
      checks: ["lint", "ratchet"],
      missing: ["ratchet"],
    });
    expect(result.groups[1]).toMatchObject({ conclusion: "failure", missing: ["proofs"] });
    expect(result.groups[2]).toMatchObject({ conclusion: "failure", missing: [] });
  });

  it("makes a group red whose check was skipped, although the gate counts a skip as green", () => {
    const skip: CheckOutcome = {
      id: "ratchet",
      status: "skip",
      seconds: 0,
      reason: "no changed files",
    };
    const result = build([pass("format"), pass("lint"), skip, pass("proofs")]);
    expect(result.green).toBe(true);
    expect(result.groups.map((group) => group.conclusion)).toEqual([
      "failure",
      "success",
      "failure",
    ]);
    expect(result.groups[0]?.missing).toEqual([]);
  });

  it("is green in every group whose checks all ran green, and red in the group without one", () => {
    expect(conclusions([pass("format"), pass("lint"), pass("ratchet"), pass("proofs")])).toEqual([
      "aletha/guardrails=success",
      "aletha/evidence=success",
      "aletha/feature-map=failure",
    ]);
  });

  it("keeps a null head and builds what parseGateResult accepts unchanged", () => {
    const result = buildGateResult({ head: null, config: CONFIG, checks: CHECKS, outcomes: [] });
    expect(result.head).toBeNull();
    expect(parseGateResult(structuredClone(result))).toEqual(result);
    expect(parseGateResult(structuredClone(FULL))).toEqual(FULL);
    expect(parseGateResult(structuredClone(build([pass("lint")])))).toEqual(build([pass("lint")]));
  });
});

describe("parseGateResult", () => {
  it("refuses what is no results file at all", () => {
    expect(issuesOf(null)[0]).toMatch(/^\(root\): /);
    expect(issuesOf({ ...FULL, schema: 2 })[0]).toMatch(/^schema: /);
  });

  it("refuses an unknown key at the root, in a check and in a group", () => {
    expect(issuesOf({ ...FULL, extra: true })).toEqual(['(root): Unrecognized key: "extra"']);
    expect(
      issuesOf(
        changed((file) => {
          Object.assign(file.checks[0] ?? {}, { output: "x" });
        }),
      ),
    ).toEqual(['checks.0: Unrecognized key: "output"']);
    expect(
      issuesOf(
        changed((file) => {
          Object.assign(file.groups[2] ?? {}, { title: "x" });
        }),
      ),
    ).toEqual(['groups.2: Unrecognized key: "title"']);
  });

  it("refuses a missing group, a fourth one and another order", () => {
    const expected = "groups: must list exactly guardrails, evidence, feature-map, in this order";
    expect(issuesOf({ ...FULL, groups: FULL.groups.slice(0, 2) })).toEqual([expected]);
    expect(issuesOf({ ...FULL, groups: [...FULL.groups, FULL.groups[2]] })).toEqual([expected]);
    const [guardrails, evidence, featureMap] = FULL.groups;
    expect(issuesOf({ ...FULL, groups: [evidence, guardrails, featureMap] })).toEqual([
      "groups.0.group: must be guardrails",
      "groups.1.group: must be evidence",
    ]);
  });

  it("refuses a stored conclusion its checks do not imply", () => {
    expect(
      issuesOf(
        changed((file) => {
          Object.assign(file.groups[1] ?? {}, { conclusion: "success" });
        }),
      ),
    ).toEqual(["groups.1.conclusion: must be failure, as its checks imply"]);
    expect(
      issuesOf(
        changed((file) => {
          Object.assign(file.groups[2] ?? {}, { conclusion: "success" });
        }),
      ),
    ).toEqual(["groups.2.conclusion: must be failure, as its checks imply"]);
  });

  it("refuses success for a group with a missing check", () => {
    const claimed = build([pass("lint")]);
    Object.assign(claimed.groups[0] ?? {}, { conclusion: "success" });
    expect(issuesOf(claimed)).toEqual([
      "groups.0.conclusion: must be failure, as its checks imply",
    ]);
  });

  it("refuses a check of a group that neither has a result nor is under missing", () => {
    const dropped = build([pass("lint")]);
    Object.assign(dropped.groups[0] ?? {}, { missing: [] });
    expect(issuesOf(dropped)).toEqual([
      "groups.0.checks: ratchet has no result in checks and is not under missing",
    ]);
    // Claiming success on top is refused as well: a check without a result was not judged.
    Object.assign(dropped.groups[0] ?? {}, { conclusion: "success" });
    expect(issuesOf(dropped)).toEqual([
      "groups.0.checks: ratchet has no result in checks and is not under missing",
      "groups.0.conclusion: must be failure, as its checks imply",
    ]);
  });

  it("refuses an id listed twice in a group's checks or missing", () => {
    const twice = build([pass("lint")]);
    Object.assign(twice.groups[0] ?? {}, {
      checks: ["lint", "ratchet", "lint"],
      missing: ["ratchet", "ratchet"],
    });
    expect(issuesOf(twice)).toEqual([
      "groups.0.checks: lint is listed twice",
      "groups.0.missing: ratchet is listed twice",
    ]);
  });

  it("refuses a red check hidden from its group", () => {
    expect(
      issuesOf(
        changed((file) => {
          Object.assign(file.groups[1] ?? {}, { checks: [], conclusion: "failure" });
        }),
      ),
    ).toEqual([
      "checks.3.group: proofs has a result, so evidence must list it under checks and not under missing",
    ]);
  });

  it("refuses a stored verdict the checks contradict, a wrong name and a stray missing id", () => {
    expect(issuesOf({ ...FULL, green: true })).toEqual(["green: must be false, as its checks say"]);
    expect(
      issuesOf(
        changed((file) => {
          Object.assign(file.groups[0] ?? {}, { name: "aletha/evidence", missing: ["nope"] });
        }),
      ),
    ).toEqual([
      "groups.0.name: must be aletha/guardrails",
      "groups.0.missing: nope is not among the group's checks",
    ]);
  });

  it("refuses a repeated check id, an unknown status and an unknown group", () => {
    expect(issuesOf({ ...FULL, checks: [...FULL.checks, FULL.checks[0]] })).toEqual([
      "checks.4.id: duplicate id, also checks.0.id",
    ]);
    expect(
      issuesOf(
        changed((file) => {
          Object.assign(file.checks[0] ?? {}, { status: "green" });
        }),
      ),
    ).toEqual(["checks.0.status: must be one of pass, skip, fail"]);
    expect(
      issuesOf(
        changed((file) => {
          Object.assign(file.checks[0] ?? {}, { group: "security" });
        }),
      ),
    ).toEqual(["checks.0.group: must be one of guardrails, evidence, feature-map"]);
  });

  it("refuses a head that is no full commit id and a digest that is no sha256", () => {
    expect(issuesOf({ ...FULL, head: "main" })).toEqual(["head: expected a full commit id"]);
    expect(issuesOf({ ...FULL, config: { path: "gate.json", sha256: "abc" } })).toEqual([
      "config.sha256: expected a sha256 in lower-case hex",
    ]);
    expect(issuesOf({ ...FULL, config: { path: "gate.json" } })[0]).toMatch(/^config\.sha256: /);
  });
});
