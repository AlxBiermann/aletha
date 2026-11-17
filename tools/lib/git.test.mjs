import { describe, expect, it } from "vitest";
import { issueFromBranch } from "./git.mjs";

describe("issueFromBranch", () => {
  it("reads the issue number from agent/<N>-<slug>", () => {
    expect(issueFromBranch("agent/42-add-readme")).toBe(42);
  });

  it("returns null for other branches", () => {
    expect(issueFromBranch("main")).toBeNull();
    expect(issueFromBranch("agent/readme")).toBeNull();
    expect(issueFromBranch("feature/agent/42-x")).toBeNull();
  });
});
