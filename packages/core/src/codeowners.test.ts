import { describe, expect, it } from "vitest";
import { CodeownersError, codeownersDifference, renderCodeowners } from "./index.ts";

// The full rendering of a realistic policy is pinned by `fixtures/codeowners/`
// (`packages/cli/src/gate/agent-paths-cases.test.ts`; core stays pure, so it reads no files).
const policy = {
  codeOwner: "example-owner",
  agentPaths: ["packages/**", "**/*.md"],
  protectedPaths: ["tools/**", "**/tsconfig*.json"],
};

function issuesOf(input: Parameters<typeof renderCodeowners>[0]): readonly string[] {
  try {
    renderCodeowners(input);
  } catch (error) {
    if (error instanceof CodeownersError) return error.issues;
    throw error;
  }
  throw new Error("expected renderCodeowners to throw");
}

describe("renderCodeowners", () => {
  it("owns everything, unowns agentPaths, owns protectedPaths again; anchors all but **/", () => {
    const lines = renderCodeowners(policy).split("\n");
    expect(lines.filter((line) => !line.startsWith("#"))).toEqual([
      "* @example-owner",
      "/packages/**",
      "**/*.md",
      "/tools/** @example-owner",
      "**/tsconfig*.json @example-owner",
      "",
    ]);
    expect(lines[0]).toContain(".trellis/policy.json");
    expect(lines.some((line) => line.startsWith("# Regenerate: trellis gate codeowners"))).toBe(
      true,
    );
  });

  it("refuses patterns CODEOWNERS cannot express, naming each index", () => {
    const reason =
      "CODEOWNERS cannot express whitespace, a control character, # or \\, or a trailing /";
    expect(
      issuesOf({
        ...policy,
        agentPaths: ["packages/**", "docs/a b.md", "docs/"],
        protectedPaths: ["tools/#x", "tools/**", "a\\b"],
      }),
    ).toEqual([
      `agentPaths.1: ${reason} in "docs/a b.md"`,
      `agentPaths.2: ${reason} in "docs/"`,
      `protectedPaths.0: ${reason} in "tools/#x"`,
      `protectedPaths.2: ${reason} in "a\\\\b"`,
    ]);
    for (const pattern of ["a\tb", "a\0b", "a\u001bb", "a\u0085b"]) {
      expect(issuesOf({ ...policy, agentPaths: [pattern] })[0]).toMatch(/^agentPaths\.0: /);
    }
  });

  it("refuses a policy without codeOwner and agentPaths", () => {
    expect(issuesOf({ protectedPaths: ["tools/**"] })).toEqual([
      "(root): codeOwner and agentPaths are required to render CODEOWNERS",
    ]);
  });
});

describe("codeownersDifference", () => {
  const text = "a\nb\n";

  it("is null for equal texts", () => {
    expect(codeownersDifference(text, text)).toBeNull();
  });

  it("names the first differing line, 1-based", () => {
    expect(codeownersDifference(text, "a\nc\n")).toEqual({ line: 2, expected: "b", actual: "c" });
    expect(codeownersDifference(text, "a\r\nb\n")).toEqual({
      line: 1,
      expected: "a",
      actual: "a\r",
    });
  });

  it("names an extra or a missing line as end of file", () => {
    expect(codeownersDifference(text, `${text}x\n`)).toEqual({
      line: 3,
      expected: "",
      actual: "x",
    });
    expect(codeownersDifference(text, "a\n")).toEqual({ line: 2, expected: "b", actual: "" });
    expect(codeownersDifference(text, "a\nb")).toEqual({ line: 3, expected: "", actual: null });
    expect(codeownersDifference("a\n", "a\n\n")).toEqual({ line: 3, expected: null, actual: "" });
  });
});
