import { describe, expect, it } from "vitest";
import { AgentResultError, parseAgentResult } from "./index.ts";

const RESULT = {
  schema: 1,
  automation: "maps",
  subject: "#12",
  run: "123.1",
  base: "a".repeat(40),
  branch: "aletha/maps-123-1",
  commits: ["b".repeat(40)],
  gate: "green",
  tokens: 1200,
  minutes: 1.5,
  failure: null,
  reason: "the gate is green over 1 commit(s)",
};

function issuesOf(change: object): string[] {
  try {
    parseAgentResult({ ...RESULT, ...change });
  } catch (error) {
    if (error instanceof AgentResultError)
      return error.issues.map((issue) => issue.split(": ")[0] ?? "");
    throw error;
  }
  return [];
}

describe("parseAgentResult", () => {
  it("accepts a pass, and a failure with whatever was reached", () => {
    expect(parseAgentResult(RESULT)).toEqual(RESULT);
    const failed = { failure: "no-commit", commits: [], gate: "not-run", tokens: null };
    expect(issuesOf(failed)).toEqual([]);
  });

  it.each<[string, object, string]>([
    ["a pass with a red gate", { gate: "red" }, "failure"],
    ["a pass without a commit", { commits: [] }, "failure"],
    ["a pass nobody measured", { tokens: null }, "failure"],
    ["an unknown failure", { failure: "tired" }, "failure"],
    ["an automation without an agent", { automation: "merge" }, "automation"],
    ["an unknown key", { note: "x" }, "note"],
    ["an option as branch", { branch: "--force" }, "branch"],
    ["a branch with a blank", { branch: "a b" }, "branch"],
    ["a reason of two lines", { reason: "a\nb" }, "reason"],
    ["tokens below zero", { tokens: -1 }, "tokens"],
  ])("refuses %s", (_name, change, key) => {
    expect(issuesOf(change)).toEqual([key]);
  });
});
