import { spawnSync } from "node:child_process";
import {
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadPolicy, validatePolicy } from "../../lib/policy.mjs";
import {
  CODEOWNERS_FILE,
  CodeownersError,
  check,
  codeownersDifference,
  renderCodeowners,
} from "./codeowners.mjs";

// The rendering and refusal lines are shared with the product's `renderCodeowners`
// (packages/cli/src/gate/agent-paths-cases.test.ts reads the same fixtures).
const ROOT = resolve(import.meta.dirname, "../../..");
const FIXTURES = join(ROOT, "fixtures/codeowners");
const readJson = (name) => JSON.parse(readFileSync(join(FIXTURES, name), "utf8"));

describe("shared CODEOWNERS rendering", () => {
  it("renders fixtures/codeowners/policy.json to fixtures/codeowners/CODEOWNERS", () => {
    const rendered = renderCodeowners(validatePolicy(readJson("policy.json")));
    expect(rendered).toBe(readFileSync(join(FIXTURES, "CODEOWNERS"), "utf8"));
  });

  const refused = readJson("refused.json");
  it.each(refused.cases)("refuses: $name", ({ set, unset = [], issues }) => {
    const input = { ...readJson(refused.policy), ...set };
    for (const key of unset) delete input[key];
    const policy = validatePolicy(input);
    expect(() => renderCodeowners(policy)).toThrow(CodeownersError);
    try {
      renderCodeowners(policy);
    } catch (error) {
      expect(error.issues).toEqual(issues);
    }
  });
});

describe("codeownersDifference", () => {
  it("is null for equal texts", () => {
    expect(codeownersDifference("a\nb\n", "a\nb\n")).toBeNull();
  });

  it("names the first differing line, 1-based", () => {
    expect(codeownersDifference("a\nb\nc\n", "a\nx\nc\n")).toEqual({
      line: 2,
      expected: "b",
      actual: "x",
    });
  });

  it("names an extra or missing line against the end of file", () => {
    expect(codeownersDifference("a\n", "a\n/tools/\n")).toEqual({
      line: 2,
      expected: "",
      actual: "/tools/",
    });
    expect(codeownersDifference("a\nb", "a")).toEqual({ line: 2, expected: "b", actual: null });
  });
});

describe("the repo's .github/CODEOWNERS", () => {
  it("is the rendering of .trellis/policy.json", () => {
    expect(readFileSync(join(ROOT, CODEOWNERS_FILE), "utf8")).toBe(renderCodeowners(loadPolicy()));
    expect(check(ROOT)).toEqual({ status: "pass" });
  });
});

describe("gate check and CLI on a scratch tree", () => {
  // Created in beforeAll, so a filtered run that skips every test here leaves nothing behind.
  let dir;
  let trees = 0;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "trellis-codeowners-"));
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** A tree with the repo's policy (`policy` overrides keys) and `codeowners` as its file. */
  function tree({ policy = {}, codeowners } = {}) {
    const root = join(dir, `tree-${++trees}`);
    mkdirSync(join(root, ".trellis"), { recursive: true });
    mkdirSync(join(root, ".github"));
    const merged = { ...loadPolicy(), ...policy };
    for (const [key, value] of Object.entries(policy)) if (value === undefined) delete merged[key];
    writeFileSync(join(root, ".trellis/policy.json"), JSON.stringify(merged));
    if (codeowners !== undefined) writeFileSync(join(root, CODEOWNERS_FILE), codeowners);
    return root;
  }

  function cli(root, ...args) {
    // The script finds its repo root from its own location, so it runs from a copy in the tree.
    for (const file of [
      "tools/lib/sh.mjs",
      "tools/lib/glob.mjs",
      "tools/lib/policy.mjs",
      "tools/gate/checks/codeowners.mjs",
    ]) {
      cpSync(join(ROOT, file), join(root, file), { recursive: true });
    }
    const script = join(root, "tools/gate/checks/codeowners.mjs");
    const result = spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: "utf8" });
    return { code: result.status, stdout: result.stdout, stderr: result.stderr };
  }

  const current = () => renderCodeowners(loadPolicy());

  it("passes on the current rendering", () => {
    expect(check(tree({ codeowners: current() }))).toEqual({ status: "pass" });
  });

  it("names the first differing line of a hand-edited file", () => {
    const result = check(tree({ codeowners: `${current()}/tools/\n` }));
    expect(result.status).toBe("fail");
    const line = current().split("\n").length;
    expect(result.output).toBe(
      [
        `.github/CODEOWNERS differs from the rendering of .trellis/policy.json at line ${line}`,
        '  expected: ""',
        '  found:    "/tools/"',
      ].join("\n"),
    );
  });

  it("fails on a symlink, even to a file with the right content", () => {
    const root = tree();
    writeFileSync(join(root, "real-codeowners"), current());
    symlinkSync("../real-codeowners", join(root, CODEOWNERS_FILE));
    expect(check(root)).toEqual({
      status: "fail",
      output: ".github/CODEOWNERS must be a regular file, not a symlink or directory",
    });
  });

  it("--write replaces a symlink with a regular file and leaves its target alone", () => {
    const root = tree();
    writeFileSync(join(root, "target"), "keep\n");
    symlinkSync("../target", join(root, CODEOWNERS_FILE));
    expect(cli(root, "--write").code).toBe(0);
    expect(lstatSync(join(root, CODEOWNERS_FILE)).isFile()).toBe(true);
    expect(readFileSync(join(root, "target"), "utf8")).toBe("keep\n");
    expect(check(root)).toEqual({ status: "pass" });
  });

  it("fails on a missing file", () => {
    const result = check(tree());
    expect(result.status).toBe("fail");
    expect(result.output).toMatch(/^\.github\/CODEOWNERS: cannot read \(ENOENT/);
  });

  it("fails on a policy without the code-owner keys, naming why", () => {
    const root = tree({
      policy: { codeOwner: undefined, agentPaths: undefined },
      codeowners: current(),
    });
    expect(check(root)).toEqual({
      status: "fail",
      output:
        "cannot render .github/CODEOWNERS from .trellis/policy.json:\n" +
        "  (root): codeOwner and agentPaths are required to render CODEOWNERS",
    });
  });

  it("fails on an invalid policy with the validator's message", () => {
    const root = tree({ policy: { codeOwner: "-a" }, codeowners: current() });
    const result = check(root);
    expect(result.status).toBe("fail");
    expect(result.output).toContain('"codeOwner" must be a GitHub login');
  });

  it("--write regenerates a hand-edited file; the check then passes", () => {
    const root = tree({ codeowners: "* @someone-else\n" });
    expect(cli(root, "--write")).toEqual({
      code: 0,
      stdout: "codeowners: wrote .github/CODEOWNERS\n",
      stderr: "",
    });
    expect(readFileSync(join(root, CODEOWNERS_FILE), "utf8")).toBe(current());
    expect(cli(root)).toEqual({
      code: 0,
      stdout: "codeowners ok: .github/CODEOWNERS\n",
      stderr: "",
    });
  });

  it("--write refuses a policy it cannot render and leaves the file alone", () => {
    const root = tree({ policy: { agentPaths: ["docs/"] }, codeowners: "keep\n" });
    const result = cli(root, "--write");
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(
      'agentPaths.0: CODEOWNERS cannot express whitespace, a control character, # or \\, or a trailing / in "docs/"',
    );
    expect(readFileSync(join(root, CODEOWNERS_FILE), "utf8")).toBe("keep\n");
  });

  it("the CLI exits 1 naming the difference, and rejects unknown arguments", () => {
    const root = tree({ codeowners: "x\n" });
    const result = cli(root);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("differs from the rendering of .trellis/policy.json at line 1");
    expect(cli(root, "--check")).toEqual({
      code: 1,
      stdout: "",
      stderr: "usage: node tools/gate/checks/codeowners.mjs [--write]\n",
    });
  });
});
