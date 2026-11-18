import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const BIN = resolve(import.meta.dirname, "../bin.ts");
const HEADER = "protected paths touched; this change needs a human merge:";

/** Runs `trellis gate protected-paths <args>` in the repo root, `input` on stdin. */
function protectedPaths(args: string[], input?: string) {
  const result = spawnSync(process.execPath, [BIN, "gate", "protected-paths", ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    ...(input === undefined ? {} : { input }),
  });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** Checks the paths in `list` (piped to `--files-from /dev/stdin`) against the repo policy. */
function check(list: string, ...args: string[]) {
  return protectedPaths(["--files-from", "/dev/stdin", ...args], list);
}

describe("trellis gate protected-paths", () => {
  it("lists each protected file with its first matching pattern and exits 1", () => {
    const list = ".github/workflows/x.yml\npackages/core/src/a.ts\nTools/hooks/stop.mjs\n";
    expect(check(list)).toEqual({
      code: 1,
      stdout: `${HEADER}\n.github/workflows/x.yml ← .github/**\nTools/hooks/stop.mjs ← tools/**\n`,
      stderr: "",
    });
  });

  it("counts the checked files when none is protected, ignoring blank lines and CRLF", () => {
    expect(check("packages/core/src/a.ts\r\n\r\n  README.md  \n\n")).toEqual({
      code: 0,
      stdout: "no protected paths touched (2 files checked)\n",
      stderr: "",
    });
  });

  it("accepts an empty list", () => {
    expect(protectedPaths(["--files-from", "/dev/null"])).toEqual({
      code: 0,
      stdout: "no protected paths touched (0 files checked)\n",
      stderr: "",
    });
  });

  it("rejects a policy without protectedPaths and names the key", () => {
    const policy = "packages/cli/fixtures/policy-no-protected-paths.json";
    const { code, stdout, stderr } = check("README.md\n", "--policy", policy);
    expect({ code, stdout }).toEqual({ code: 1, stdout: "" });
    expect(stderr).toContain(`policy invalid: ${policy}`);
    expect(stderr).toMatch(/^ {2}protectedPaths: /m);
  });

  it("rejects a policy with unsupported glob syntax and names the item", () => {
    const policy = "fixtures/policy/cases/invalid/protectedPaths.1--negation.json";
    const { code, stdout, stderr } = check("README.md\n", "--policy", policy);
    expect({ code, stdout }).toEqual({ code: 1, stdout: "" });
    expect(stderr).toMatch(/^ {2}protectedPaths\.1: unsupported glob syntax/m);
  });

  it("rejects a missing policy file", () => {
    const { code, stderr } = check("README.md\n", "--policy", "does-not-exist.json");
    expect(code).toBe(1);
    expect(stderr).toContain("policy invalid: does-not-exist.json");
  });

  it("rejects an unreadable file list", () => {
    const { code, stdout, stderr } = protectedPaths(["--files-from", "does-not-exist.txt"]);
    expect({ code, stdout }).toEqual({ code: 1, stdout: "" });
    expect(stderr).toBe(
      "protected-paths: ENOENT: no such file or directory, open 'does-not-exist.txt'\n",
    );
  });

  it("requires --files-from", () => {
    const { code, stdout, stderr } = protectedPaths([]);
    expect({ code, stdout }).toEqual({ code: 1, stdout: "" });
    expect(stderr).toContain("--files-from");
  });
});
