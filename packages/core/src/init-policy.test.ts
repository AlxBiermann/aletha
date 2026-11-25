import { describe, expect, it } from "vitest";
import {
  INITIAL_PROTECTED_PATHS,
  PolicyError,
  initialPolicy,
  parsePolicy,
  protectedFiles,
} from "./index.ts";

// Stage 0's reader accepting the same plan is pinned in
// `packages/cli/src/policy/policy-cases.test.ts`: core reads no files and imports nothing of tools/.

function issuesOf(answers: unknown): readonly string[] {
  try {
    initialPolicy(answers as { repo: string });
  } catch (error) {
    if (error instanceof PolicyError) return error.issues;
    throw error;
  }
  throw new Error("expected initialPolicy to throw");
}

describe("initialPolicy", () => {
  const policy = initialPolicy({ repo: "acme/shop" });

  it("plans a policy with auto-merge off, no override and one ticket in progress", () => {
    expect(policy).toEqual({
      schema: 1,
      board: { repo: "acme/shop" },
      branchPrefix: "agent/",
      wip: { maxInProgress: 1 },
      protectedPaths: INITIAL_PROTECTED_PATHS,
      autoMerge: { enabled: false, mode: "native", method: "squash" },
    });
    expect(Object.keys(policy)).toEqual([
      "schema",
      "board",
      "branchPrefix",
      "wip",
      "protectedPaths",
      "autoMerge",
    ]);
  });

  it("plans what the product's reader accepts unchanged, also after a JSON round trip", () => {
    expect(parsePolicy(JSON.parse(JSON.stringify(policy)))).toEqual(policy);
  });

  it("hands out its own copy of the list", () => {
    expect(policy.protectedPaths).not.toBe(INITIAL_PROTECTED_PATHS);
    expect(new Set(INITIAL_PROTECTED_PATHS).size).toBe(INITIAL_PROTECTED_PATHS.length);
  });

  it("protects what steers the gate and the agent, at the root and in a workspace package", () => {
    const steering = [
      ".github/workflows/gate.yml",
      ".githooks/pre-push",
      ".claude/settings.json",
      ".cursor/hooks.json",
      ".codex/hooks.json",
      ".omp/hooks/pre/aletha.ts",
      ".aletha/policy.json",
      ".aletha/gate.json",
      "eslint.config.mjs",
      "apps/web/eslint.config.ratchet.mjs",
      "tsconfig.json",
      "apps/web/tsconfig.build.json",
      "package.json",
      "apps/web/package.json",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      ".pnpmfile.cjs",
      "package-lock.json",
      "npm-shrinkwrap.json",
      "yarn.lock",
      ".yarnrc.yml",
      "bun.lock",
      "bun.lockb",
      ".npmrc",
      "AGENTS.md",
      "docs/AGENTS.md",
      "CLAUDE.md",
      ".agents/skills/verify-shop/SKILL.md",
      "CODEOWNERS",
      ".github/CODEOWNERS",
    ];
    expect(protectedFiles(steering, policy.protectedPaths).map(({ file }) => file)).toEqual(
      steering,
    );
  });

  it("leaves source, tests, docs, evidence and the rest of a skill to the agent", () => {
    const free = [
      "src/app.ts",
      "apps/web/src/app.test.ts",
      "README.md",
      "docs/guide.md",
      ".aletha/evidence/7/evidence.json",
      ".aletha/corrections.jsonl",
      ".aletha/baseline.json",
      ".agents/skills/verify-shop/features/cart.md",
    ];
    expect(protectedFiles(free, policy.protectedPaths)).toEqual([]);
  });

  it.each([
    ["no slash", { repo: "shop" }],
    ["a path below the repository", { repo: "acme/shop/web" }],
    ["a blank in the name", { repo: "acme/my shop" }],
    ["an empty answer", { repo: "" }],
    ["no answer", {}],
    ["a number", { repo: 7 }],
  ])("refuses %s, naming board.repo", (_name, answers) => {
    const issues = issuesOf(answers);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatch(/^board\.repo: /);
  });
});
