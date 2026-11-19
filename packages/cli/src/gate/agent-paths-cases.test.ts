import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  CodeownersError,
  humanMergeFiles,
  parsePolicy,
  protectedFiles,
  renderCodeowners,
} from "@trellis/core";
import { describe, expect, it } from "vitest";

// The code-owner model on the shared fixtures that Stage 0 reads too (#128): the human-merge
// verdicts of `fixtures/protected-paths/agent-paths.json` and the rendering pinned by
// `fixtures/codeowners/`. core stays pure, so the file IO lives here.
const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const FIXTURES = join(REPO_ROOT, "fixtures");

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(join(FIXTURES, path), "utf8")) as unknown;
}

const { policy: policyFile, cases } = readJson("protected-paths/agent-paths.json") as {
  policy: string;
  cases: { file: string; needs: string | null; why: string }[];
};
const policy = parsePolicy(readJson(join("protected-paths", policyFile)));

describe("shared agent-paths cases", () => {
  it("the fixture policy has the code-owner keys", () => {
    expect(policy.codeOwner).toBeDefined();
    expect(policy.agentPaths).toBeDefined();
  });

  it.each(cases)("$file: $why", ({ file, needs }) => {
    expect(humanMergeFiles([file], policy)).toEqual(
      needs === null ? [] : [{ file, pattern: needs }],
    );
  });

  it("keeps input order over all cases", () => {
    const files = cases.map((c) => c.file);
    expect(humanMergeFiles(files, policy).map((hit) => hit.file)).toEqual(
      cases.filter((c) => c.needs !== null).map((c) => c.file),
    );
  });
});

describe("the same policy without the code-owner keys", () => {
  it("humanMergeFiles gives protectedFiles' verdicts", () => {
    const files = cases.map((c) => c.file);
    const { protectedPaths } = policy;
    expect(humanMergeFiles(files, { protectedPaths })).toEqual(
      protectedFiles(files, protectedPaths),
    );
  });
});

describe("shared CODEOWNERS rendering", () => {
  it("renders fixtures/codeowners/policy.json to fixtures/codeowners/CODEOWNERS", () => {
    const rendered = renderCodeowners(parsePolicy(readJson("codeowners/policy.json")));
    expect(rendered).toBe(readFileSync(join(FIXTURES, "codeowners/CODEOWNERS"), "utf8"));
  });
});

const refused = readJson("codeowners/refused.json") as {
  policy: string;
  cases: { name: string; set?: object; unset?: string[]; issues: string[] }[];
};

describe("shared CODEOWNERS refusals", () => {
  it.each(refused.cases)("$name", ({ set, unset = [], issues }) => {
    const input = { ...(readJson(join("codeowners", refused.policy)) as object), ...set };
    for (const key of unset) Reflect.deleteProperty(input, key);
    const policy = parsePolicy(input);
    expect(() => renderCodeowners(policy)).toThrow(CodeownersError);
    try {
      renderCodeowners(policy);
    } catch (error) {
      expect((error as CodeownersError).issues).toEqual(issues);
    }
  });
});
