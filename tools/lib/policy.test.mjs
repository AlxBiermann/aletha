import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadPolicy, validatePolicy } from "./policy.mjs";

// The same cases drive `packages/cli/src/policy/policy-cases.test.ts`, so both validators agree.
const REPO_ROOT = resolve(import.meta.dirname, "../..");
const CASES = join(REPO_ROOT, "fixtures/policy/cases");
/** `<key.path>--<case>.json`: the key path the validator must name. */
const CASE_NAME = /^([A-Za-z]+(?:\.[A-Za-z0-9]+)*)--[a-z0-9-]+\.json$/;

function caseFiles(kind) {
  return readdirSync(join(CASES, kind))
    .filter((file) => file.endsWith(".json"))
    .sort();
}

function readCase(kind, file) {
  return JSON.parse(readFileSync(join(CASES, kind, file), "utf8"));
}

const tempDirs = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("policy cases", () => {
  it.each(caseFiles("valid"))("accepts %s", (file) => {
    const policy = readCase("valid", file);
    expect(validatePolicy(policy)).toEqual(policy);
  });

  it.each(caseFiles("invalid"))("rejects %s and names its key path", (file) => {
    const keyPath = CASE_NAME.exec(file)?.[1];
    expect(keyPath, `${file} must be named <key.path>--<case>.json`).toBeDefined();
    expect(() => validatePolicy(readCase("invalid", file))).toThrow(`"${keyPath}"`);
  });
});

describe("repo policy", () => {
  it("accepts the repo policy", () => {
    expect(loadPolicy(REPO_ROOT).schema).toBe(1);
  });
});

describe("loadPolicy", () => {
  it("loads and validates the file under a root", () => {
    const root = mkdtempSync(join(tmpdir(), "trellis-policy-"));
    tempDirs.push(root);
    mkdirSync(join(root, ".trellis"));
    copyFileSync(join(CASES, "valid/native-squash.json"), join(root, ".trellis/policy.json"));
    expect(loadPolicy(root).board.number).toBe(1);
    writeFileSync(join(root, ".trellis/policy.json"), "{");
    expect(() => loadPolicy(root)).toThrow("invalid JSON");
  });

  it("names the root when the policy is not an object", () => {
    expect(() => validatePolicy([])).toThrow('"(root)" must be an object, got array');
  });
});
