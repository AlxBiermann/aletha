import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadPolicy, validatePolicy } from "./policy.mjs";

function validPolicy() {
  return {
    schema: 1,
    board: { owner: "AlxBiermann", number: 1, repo: "AlxBiermann/trellis" },
    branchPrefix: "agent/",
    wip: { maxInProgress: 1 },
    protectedPaths: ["tools/**"],
    autoMerge: {
      enabled: true,
      mode: "native",
      method: "squash",
      override: { grantedBy: "AlxBiermann", grantedAt: "2026-11-17", reason: "bootstrap" },
    },
  };
}

const tempDirs = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("policy", () => {
  it("accepts the bootstrap policy", () => {
    expect(validatePolicy(validPolicy())).toEqual(validPolicy());
  });

  it("names the missing key path", () => {
    const policy = validPolicy();
    delete policy.autoMerge.override.reason;
    expect(() => validatePolicy(policy)).toThrow('"autoMerge.override.reason"');
  });

  it("names the key path of a wrongly typed value", () => {
    const policy = validPolicy();
    policy.protectedPaths = ["tools/**", 3];
    expect(() => validatePolicy(policy)).toThrow('"protectedPaths[1]"');
    policy.protectedPaths = "tools/**";
    expect(() => validatePolicy(policy)).toThrow('"protectedPaths" must be an array');
  });

  it("rejects an unknown auto-merge mode", () => {
    const policy = validPolicy();
    policy.autoMerge.mode = "yolo";
    expect(() => validatePolicy(policy)).toThrow('"autoMerge.mode"');
  });

  it("loads and validates the file under a root", () => {
    const root = mkdtempSync(join(tmpdir(), "trellis-policy-"));
    tempDirs.push(root);
    mkdirSync(join(root, ".trellis"));
    writeFileSync(join(root, ".trellis/policy.json"), JSON.stringify(validPolicy()));
    expect(loadPolicy(root).board.number).toBe(1);
    writeFileSync(join(root, ".trellis/policy.json"), "{");
    expect(() => loadPolicy(root)).toThrow("invalid JSON");
  });
});
