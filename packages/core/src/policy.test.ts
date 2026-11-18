import { describe, expect, it } from "vitest";
import { PolicyError, parsePolicy } from "./index.ts";

// core stays pure (no file IO), so the repo policy is inlined here.
const repoPolicy = {
  schema: 1,
  board: { owner: "AlxBiermann", number: 1, repo: "AlxBiermann/trellis" },
  branchPrefix: "agent/",
  wip: { maxInProgress: 1 },
  protectedPaths: [".github/**", "tools/**", "**/tsconfig*.json"],
  autoMerge: {
    enabled: true,
    mode: "native",
    method: "squash",
    override: {
      grantedBy: "AlxBiermann",
      grantedAt: "2026-11-17",
      reason: "Owner decision at bootstrap.",
    },
  },
};

function issuesOf(input: unknown): readonly string[] {
  try {
    parsePolicy(input);
  } catch (error) {
    if (error instanceof PolicyError) return error.issues;
    throw error;
  }
  throw new Error("expected parsePolicy to throw");
}

describe("parsePolicy", () => {
  it("accepts the repo policy", () => {
    expect(parsePolicy(repoPolicy)).toEqual(repoPolicy);
  });

  it("rejects a policy without protectedPaths and names the key", () => {
    const issues = issuesOf({ ...repoPolicy, protectedPaths: undefined });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatch(/^protectedPaths: /);
  });

  it("names the dotted path of nested keys", () => {
    const badMode = { ...repoPolicy, autoMerge: { ...repoPolicy.autoMerge, mode: "yolo" } };
    expect(issuesOf(badMode)[0]).toMatch(/^autoMerge\.mode: /);
  });

  it("names array indices in the path", () => {
    const emptyPattern = { ...repoPolicy, protectedPaths: ["tools/**", ""] };
    expect(issuesOf(emptyPattern)[0]).toMatch(/^protectedPaths\.1: /);
  });

  it("rejects empty protectedPaths and names the key path", () => {
    expect(issuesOf({ ...repoPolicy, protectedPaths: [] })).toEqual([
      "protectedPaths: must list at least one pattern",
    ]);
  });

  it.each(["{", "}", "[", "]", "!"])(
    "rejects protectedPaths with unsupported glob syntax %s and names the key path",
    (char) => {
      const issues = issuesOf({ ...repoPolicy, protectedPaths: ["tools/**", `a${char}.yml`] });
      expect(issues).toHaveLength(1);
      expect(issues[0]).toMatch(/^protectedPaths\.1: unsupported glob syntax/);
      expect(issues[0]).toContain("only *, ? and ** are supported");
    },
  );

  it("rejects a non-object at the root", () => {
    expect(issuesOf(null)[0]).toMatch(/^\(root\): /);
  });

  it("puts every issue into the error message", () => {
    expect(() => parsePolicy({})).toThrow(/board: [\s\S]*protectedPaths: /);
  });
});
