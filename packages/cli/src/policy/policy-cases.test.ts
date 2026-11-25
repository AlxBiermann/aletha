import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { PolicyError, initialPolicy, parsePolicy } from "@aletha/core";
import { describe, expect, it } from "vitest";

// The same cases drive `tools/lib/policy.test.mjs`, so Stage 0 and core agree. core stays pure,
// so the file IO lives here.
const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const CASES = join(REPO_ROOT, "fixtures/policy/cases");
/** `<key.path>--<case>.json`: the key path the validator must name. */
const CASE_NAME = /^([A-Za-z]+(?:\.[A-Za-z0-9]+)*)--[a-z0-9-]+\.json$/;

// Imported by URL: tools/ is untyped Stage 0 ESM (and never imports packages/).
const stage0 = (await import(pathToFileURL(join(REPO_ROOT, "tools/lib/policy.mjs")).href)) as {
  validatePolicy: (policy: unknown) => unknown;
};

function caseFiles(kind: "valid" | "invalid"): string[] {
  return readdirSync(join(CASES, kind))
    .filter((file) => file.endsWith(".json"))
    .sort((a, b) => a.localeCompare(b));
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8")) as unknown;
}

/** Key paths named by the `PolicyError` that `parsePolicy` throws for `input`. */
function rejectedKeyPaths(input: unknown): string[] {
  try {
    parsePolicy(input);
  } catch (error) {
    if (!(error instanceof PolicyError)) throw error;
    return [...new Set(error.issues.map((issue) => issue.slice(0, issue.indexOf(": "))))];
  }
  throw new Error("expected parsePolicy to throw");
}

describe("policy cases", () => {
  it.each(caseFiles("valid"))("accepts %s", (file) => {
    const policy = readJson(join(CASES, "valid", file));
    expect(parsePolicy(policy)).toEqual(policy);
  });

  it.each(caseFiles("invalid"))("rejects %s and names its key path", (file) => {
    const keyPath = CASE_NAME.exec(file)?.[1];
    expect(keyPath, `${file} must be named <key.path>--<case>.json`).toBeDefined();
    expect(rejectedKeyPaths(readJson(join(CASES, "invalid", file)))).toEqual([keyPath]);
  });
});

describe("repo policy", () => {
  it("accepts the repo policy", () => {
    expect(parsePolicy(readJson(join(REPO_ROOT, ".aletha/policy.json"))).schema).toBe(1);
  });
});

describe("the policy `initialPolicy` plans", () => {
  it("is accepted unchanged by both readers, as planned and as the JSON file init writes", () => {
    const planned = initialPolicy({ repo: "acme/shop" });
    const written = JSON.parse(JSON.stringify(planned)) as unknown;
    expect(planned.autoMerge).toEqual({ enabled: false, mode: "native", method: "squash" });
    expect(parsePolicy(written)).toEqual(planned);
    expect(stage0.validatePolicy(written)).toEqual(planned);
    expect(stage0.validatePolicy(planned)).toEqual(planned);
  });
});
