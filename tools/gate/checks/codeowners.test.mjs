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
import { CODEOWNERS_FILE, CodeownersError, renderCodeowners } from "./codeowners.mjs";

// The rendering and refusal lines are shared with the product's `renderCodeowners`
// (packages/cli/src/gate/agent-paths-cases.test.ts reads the same fixtures). Since #593 the gate
// row `codeowners` checks the file with the product (`aletha gate codeowners --check`,
// packages/cli/src/gate/codeowners.test.ts); this script only writes it.
const ROOT = resolve(import.meta.dirname, "../../..");
const FIXTURES = join(ROOT, "fixtures/codeowners");
const readJson = (name) => JSON.parse(readFileSync(join(FIXTURES, name), "utf8"));
const USAGE =
  "usage: node tools/gate/checks/codeowners.mjs --write (to check the file: pnpm gate --only codeowners)\n";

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

describe("the repo's .github/CODEOWNERS", () => {
  it("is the rendering of .aletha/policy.json", () => {
    expect(readFileSync(join(ROOT, CODEOWNERS_FILE), "utf8")).toBe(renderCodeowners(loadPolicy()));
  });
});

describe("--write on a scratch tree", () => {
  // Created in beforeAll, so a filtered run that skips every test here leaves nothing behind.
  let dir;
  let trees = 0;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "aletha-codeowners-"));
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** A tree with the repo's policy (`policy` overrides keys) and `codeowners` as its file. */
  function tree({ policy = {}, codeowners } = {}) {
    const root = join(dir, `tree-${++trees}`);
    mkdirSync(join(root, ".aletha"), { recursive: true });
    mkdirSync(join(root, ".github"));
    const merged = { ...loadPolicy(), ...policy };
    for (const [key, value] of Object.entries(policy)) if (value === undefined) delete merged[key];
    writeFileSync(join(root, ".aletha/policy.json"), JSON.stringify(merged));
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
  const written = (root) => readFileSync(join(root, CODEOWNERS_FILE), "utf8");

  it("regenerates a hand-edited file", () => {
    const root = tree({ codeowners: "* @someone-else\n" });
    expect(cli(root, "--write")).toEqual({
      code: 0,
      stdout: "codeowners: wrote .github/CODEOWNERS\n",
      stderr: "",
    });
    expect(written(root)).toBe(current());
  });

  it("writes a missing file", () => {
    const root = tree();
    expect(cli(root, "--write").code).toBe(0);
    expect(written(root)).toBe(current());
  });

  it("replaces a symlink with a regular file and leaves its target alone", () => {
    const root = tree();
    writeFileSync(join(root, "target"), "keep\n");
    symlinkSync("../target", join(root, CODEOWNERS_FILE));
    expect(cli(root, "--write").code).toBe(0);
    expect(lstatSync(join(root, CODEOWNERS_FILE)).isFile()).toBe(true);
    expect(written(root)).toBe(current());
    expect(readFileSync(join(root, "target"), "utf8")).toBe("keep\n");
  });

  it("refuses a policy it cannot render and leaves the file alone", () => {
    const root = tree({ policy: { agentPaths: ["docs/"] }, codeowners: "keep\n" });
    const result = cli(root, "--write");
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(
      'agentPaths.0: CODEOWNERS cannot express whitespace, a control character, # or \\, or a trailing / in "docs/"',
    );
    expect(written(root)).toBe("keep\n");
  });

  it("refuses a policy without the code-owner keys, naming why, and leaves the file alone", () => {
    const root = tree({
      policy: { codeOwner: undefined, agentPaths: undefined },
      codeowners: "x\n",
    });
    expect(cli(root, "--write")).toEqual({
      code: 1,
      stdout: "",
      stderr:
        "codeowners: cannot render .github/CODEOWNERS from .aletha/policy.json:\n" +
        "  (root): codeOwner and agentPaths are required to render CODEOWNERS\n",
    });
    expect(written(root)).toBe("x\n");
  });

  it("checks nothing: without --write, or with any other argument, it prints its usage", () => {
    const root = tree({ codeowners: "x\n" });
    for (const args of [[], ["--check"], ["--write", "--check"]]) {
      expect(cli(root, ...args), args.join(" ")).toEqual({ code: 1, stdout: "", stderr: USAGE });
    }
    expect(written(root)).toBe("x\n");
  });
});
