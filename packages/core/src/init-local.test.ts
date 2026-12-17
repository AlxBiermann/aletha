import { describe, expect, it } from "vitest";
import {
  INITIAL_PROTECTED_PATHS,
  PolicyError,
  checkPhase,
  initialPolicy,
  localGateConfig,
  localPolicy,
  parseGateConfig,
  parsePolicy,
} from "./index.ts";

function baseIssues(base: string): readonly string[] {
  try {
    localPolicy({ base });
  } catch (error) {
    if (error instanceof PolicyError) return error.issues;
    throw error;
  }
  throw new Error("expected localPolicy to throw");
}

describe("localPolicy: base and the policy reader", () => {
  it("plans the local tracker without board, with the base and initialPolicy's defaults", () => {
    const policy = localPolicy({ base: "refs/heads/trunk" });
    const { branchPrefix } = initialPolicy({ repo: "acme/shop" });
    expect(policy).toEqual({
      schema: 1,
      tracker: { adapter: "local" },
      base: "refs/heads/trunk",
      branchPrefix,
      wip: { maxInProgress: 1 },
      protectedPaths: INITIAL_PROTECTED_PATHS,
      autoMerge: { enabled: false, mode: "native", method: "squash" },
    });
    expect("board" in policy).toBe(false);
    expect(parsePolicy(JSON.parse(JSON.stringify(policy)))).toEqual(policy);
  });

  it("takes a remote-tracking base as it is", () => {
    expect(localPolicy({ base: "refs/remotes/origin/main" }).base).toBe("refs/remotes/origin/main");
  });

  it.each(["main", "refs/heads/a..b", "refs/heads/x y", ""])(
    "refuses the base %j that is no full ref name, on the key base",
    (base) => {
      const issues = baseIssues(base);
      expect(issues.length).toBeGreaterThan(0);
      expect(issues.every((issue) => issue.startsWith("base: "))).toBe(true);
    },
  );
});

describe("localGateConfig: rows the gate config reader accepts (base of a local folder)", () => {
  const cli = "aletha";

  it("has the script rows, then skills, corrections, feature-map and evidence, and parses", () => {
    const config = localGateConfig({
      cli,
      scripts: { names: ["build", "test", "lint", "typecheck"], run: "pnpm run" },
    });
    expect(config.checks.map(({ id }) => id)).toEqual([
      "lint",
      "typecheck",
      "test",
      "skills",
      "corrections",
      "feature-map",
      "evidence",
    ]);
    expect(config.checks.slice(0, 3).map(({ run }) => run)).toEqual([
      "pnpm run lint",
      "pnpm run typecheck",
      "pnpm run test",
    ]);
    expect(config.checks.slice(3).map(({ use }) => use)).toEqual([
      "aletha/skills",
      "aletha/corrections",
      "aletha/map-lint",
      "aletha/evidence",
    ]);
    const parsed = parseGateConfig(JSON.parse(JSON.stringify(config)));
    expect(parsed.checks.map(({ id }) => id)).toEqual(config.checks.map(({ id }) => id));
  });

  it("has no ratchet, map-drift or edit command, and only the built-ins without scripts", () => {
    const config = localGateConfig({ cli });
    expect(config.checks.map(({ id }) => id)).toEqual([
      "skills",
      "corrections",
      "feature-map",
      "evidence",
    ]);
    expect(config.checks.some(({ edit }) => edit !== undefined)).toBe(false);
    const parsed = parseGateConfig(config);
    expect(parsed.checks.map((check) => checkPhase(check))).toEqual([
      "static",
      "static",
      "static",
      "static",
    ]);
  });

  it("stop names the local task command for a decision and for the last red round", () => {
    const config = localGateConfig({ cli: "node /opt/aletha/bin.ts" });
    expect(parseGateConfig(config).stop).toEqual({
      next: 'Fix the cause. If blocked on a human decision, run `node /opt/aletha/bin.ts task block {issue} "<question, options, your recommendation>"`.',
      handoff:
        'Round {rounds} is still red. Stop fixing and run `node /opt/aletha/bin.ts task block {issue} "<what each round tried and what is still red>"`.',
    });
  });

  it("names the CLI in the corrections row's fix", () => {
    const config = localGateConfig({ cli: "node /opt/aletha/bin.ts" });
    const corrections = config.checks.find(({ id }) => id === "corrections");
    expect(corrections?.fix).toContain("`node /opt/aletha/bin.ts correct add ");
  });
});
