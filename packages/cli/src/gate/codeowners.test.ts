import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const BIN = resolve(import.meta.dirname, "../bin.ts");
const POLICY = "fixtures/codeowners/policy.json";
const EXPECTED = readFileSync(join(REPO_ROOT, "fixtures/codeowners/CODEOWNERS"), "utf8");

const SCRATCH = mkdtempSync(join(tmpdir(), "trellis-codeowners-"));
afterAll(() => {
  rmSync(SCRATCH, { recursive: true, force: true });
});

/** Runs `trellis gate codeowners <args>` in the repo root. */
function codeowners(args: string[]) {
  const result = spawnSync(process.execPath, [BIN, "gate", "codeowners", ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** Writes `content` to a scratch file and returns its path. */
function scratch(name: string, content: string): string {
  const file = join(SCRATCH, name);
  writeFileSync(file, content);
  return file;
}

describe("trellis gate codeowners", () => {
  it("prints the rendering of the policy", () => {
    expect(codeowners(["--policy", POLICY])).toEqual({ code: 0, stdout: EXPECTED, stderr: "" });
  });

  it("--check accepts a file equal to the rendering", () => {
    const file = scratch("CODEOWNERS", EXPECTED);
    expect(codeowners(["--policy", POLICY, "--check", file])).toEqual({
      code: 0,
      stdout: `codeowners ok: ${file}\n`,
      stderr: "",
    });
  });

  it("--check names the first differing line, both versions and the fix", () => {
    const file = scratch("stale", EXPECTED.replace("/docs/**\n", "/docs/** @someone\n"));
    const line = EXPECTED.split("\n").indexOf("/docs/**") + 1;
    expect(codeowners(["--policy", POLICY, "--check", file])).toEqual({
      code: 1,
      stdout: "",
      stderr: [
        `codeowners: ${file} differs from the rendering of ${POLICY} at line ${String(line)}`,
        '  expected: "/docs/**"',
        '  found:    "/docs/** @someone"',
        `  fix: trellis gate codeowners --policy ${POLICY} > ${file}`,
        "",
      ].join("\n"),
    });
  });

  it("--check names an appended line against the end of the rendering", () => {
    const file = scratch("appended", `${EXPECTED}/docs/ @someone\n`);
    const result = codeowners(["--policy", POLICY, "--check", file]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(`at line ${String(EXPECTED.split("\n").length)}\n`);
    expect(result.stderr).toContain('  expected: ""\n  found:    "/docs/ @someone"\n');
  });

  it("--check fails on a missing file", () => {
    const result = codeowners(["--policy", POLICY, "--check", join(SCRATCH, "missing")]);
    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/^codeowners: ENOENT/);
  });

  it("refuses a policy without the code-owner keys", () => {
    expect(codeowners(["--policy", "fixtures/protected-paths/repo/.trellis/policy.json"])).toEqual({
      code: 1,
      stdout: "",
      stderr:
        "codeowners: cannot render fixtures/protected-paths/repo/.trellis/policy.json\n" +
        "  (root): codeOwner and agentPaths are required to render CODEOWNERS\n",
    });
  });

  it("refuses a pattern CODEOWNERS cannot express, naming its index", () => {
    const policy = JSON.parse(readFileSync(join(REPO_ROOT, POLICY), "utf8")) as {
      agentPaths: string[];
    };
    policy.agentPaths.push("docs/a b.md");
    const file = scratch("space.json", JSON.stringify(policy));
    const result = codeowners(["--policy", file]);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(
      `\n  agentPaths.${String(policy.agentPaths.length - 1)}: CODEOWNERS cannot express`,
    );
  });

  it("reports an invalid policy with its key path", () => {
    const policy = JSON.parse(readFileSync(join(REPO_ROOT, POLICY), "utf8")) as object;
    const file = scratch("no-owner.json", JSON.stringify({ ...policy, codeOwner: undefined }));
    expect(codeowners(["--policy", file])).toEqual({
      code: 1,
      stdout: "",
      stderr: `policy invalid: ${file}\n  codeOwner: required with agentPaths\n`,
    });
  });
});
