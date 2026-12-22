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

describe("decisionModel redaction", () => {
  const policy = readCase("valid", "decision-model-hosted.json");
  const hosted = policy.decisionModel;
  const local = readCase("valid", "decision-model-local-ipv4.json").decisionModel;

  it.each([
    ["decisionModel", ["inert-value"]],
    ["decisionModel.provider", { ...hosted, provider: "inert-provider" }],
    ["decisionModel.model", { ...local, model: { token: "inert-token" } }],
    ["decisionModel.apiKey", { ...hosted, apiKey: "inert-key" }],
    ["decisionModel.headers", { ...local, headers: { authorization: "inert-header" } }],
    ["decisionModel.auth", { ...local, auth: "inert-auth" }],
    ["decisionModel.baseUrl", { ...local, baseUrl: "http://inert-user:inert-pass@localhost" }],
    ["decisionModel.baseUrl", { ...hosted, baseUrl: "https://inert-user@localhost" }],
    ["decisionModel.a\\u{a}\\u{1b}[31m", { ...hosted, "a\n\u001b[31m": "inert-value" }],
  ])("names %s without exposing the value", (path, decisionModel) => {
    try {
      validatePolicy({ ...policy, decisionModel });
    } catch (error) {
      expect(error.message).toContain(`"${path}"`);
      expect(error.message).not.toMatch(/inert-|[\n\r]/);
      return;
    }
    throw new Error(`expected a refusal at ${path}`);
  });
});

describe("autoMerge.override", () => {
  const off = readCase("valid", "auto-merge-off-without-override.json");
  const override = { grantedBy: "example", grantedAt: "2026-01-01", reason: "Fixture." };
  const withAutoMerge = (autoMerge) => ({ ...off, autoMerge: { ...off.autoMerge, ...autoMerge } });

  it("is required exactly while auto-merge is on", () => {
    expect(validatePolicy(off).autoMerge).not.toHaveProperty("override");
    expect(() => validatePolicy(withAutoMerge({ enabled: true }))).toThrow(
      '.aletha/policy.json: "autoMerge.override" is missing',
    );
    expect(validatePolicy(withAutoMerge({ enabled: true, override })).autoMerge.override).toEqual(
      override,
    );
  });

  it("is not required beside a confirmed level of 3 or more", () => {
    const at = (confirmed) => ({
      ...withAutoMerge({ enabled: true }),
      level: { confirmed, confirmedBy: "example", confirmedAt: "2026-01-01" },
    });
    expect(validatePolicy(at(3)).autoMerge.enabled).toBe(true);
    expect(() => validatePolicy(at(2))).toThrow('"autoMerge.override" is missing');
  });

  it("is accepted while auto-merge is off, and checked like any override", () => {
    expect(validatePolicy(withAutoMerge({ override })).autoMerge.override).toEqual(override);
    expect(() => validatePolicy(withAutoMerge({ override: { ...override, reason: "" } }))).toThrow(
      '"autoMerge.override.reason" must be a non-empty string',
    );
    expect(() => validatePolicy(withAutoMerge({ override: null }))).toThrow(
      '"autoMerge.override" must be an object, got null',
    );
  });
});

describe("loadPolicy", () => {
  it("loads and validates the file under a root", () => {
    const root = mkdtempSync(join(tmpdir(), "aletha-policy-"));
    tempDirs.push(root);
    mkdirSync(join(root, ".aletha"));
    copyFileSync(join(CASES, "valid/native-squash.json"), join(root, ".aletha/policy.json"));
    expect(loadPolicy(root).board.number).toBe(1);
    writeFileSync(join(root, ".aletha/policy.json"), "{");
    expect(() => loadPolicy(root)).toThrow("invalid JSON");
  });

  it("names the root when the policy is not an object", () => {
    expect(() => validatePolicy([])).toThrow('"(root)" must be an object, got array');
  });
});
