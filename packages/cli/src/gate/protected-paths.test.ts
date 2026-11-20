import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const BIN = resolve(import.meta.dirname, "../bin.ts");
const STAGE0 = join(REPO_ROOT, "tools/gate/checks/protected-paths.mjs");
const HEADER = "protected paths touched; this change needs a human merge:";
// List parsing on its own: names outside the repo policy's `agentPaths` (a leading space, a split
// `.agents/skills/a`) would add `(outside agentPaths)` hits, so these use a policy that protects
// only `tools/**` and `.github/**` and has no `agentPaths`.
const NO_AGENT_PATHS = ["--policy", "fixtures/policy/cases/valid/native-squash.json"];

const { lists: sharedLists } = JSON.parse(
  readFileSync(join(REPO_ROOT, "fixtures/protected-paths/lists.json"), "utf8"),
) as { lists: { name: string; nul: boolean; list: string }[] };

// Lists are written to files: `/dev/stdin` fails when Node spawns the child with `input`, which
// on Linux is a socket (ENXIO), not a pipe. Created in beforeAll, so a filtered run that skips
// every test here leaves nothing behind.
let listDir = "";
beforeAll(() => {
  listDir = mkdtempSync(join(tmpdir(), "trellis-protected-paths-"));
});
afterAll(() => {
  rmSync(listDir, { recursive: true, force: true });
});

/** Runs `node <script> <args>` in the repo root. */
function run(script: string[], args: string[]) {
  const result = spawnSync(process.execPath, [...script, ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** Runs `trellis gate protected-paths <args>` in the repo root. */
function protectedPaths(args: string[]) {
  return run([BIN, "gate", "protected-paths"], args);
}

let lists = 0;

/** Writes `list` to a fresh file for `--files-from` and returns its path. */
function listFile(list: string): string {
  const file = join(listDir, `list-${String(++lists)}.txt`);
  writeFileSync(file, list);
  return file;
}

/** Checks the paths in `list` (written to a file for `--files-from`) against the repo policy. */
function check(list: string, ...args: string[]) {
  return protectedPaths(["--files-from", listFile(list), ...args]);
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

  it("with agentPaths in the policy, also lists files outside them, matched case-sensitively", () => {
    const policy = "fixtures/protected-paths/agent-paths-policy.json";
    const list = "Packages/a.ts\npackages/core/src/a.ts\ntools/x.mjs\n.gitignore\n";
    expect(check(list, "--policy", policy)).toEqual({
      code: 1,
      stdout:
        `${HEADER}\nPackages/a.ts ← (outside agentPaths)\ntools/x.mjs ← tools/**\n` +
        ".gitignore ← (outside agentPaths)\n",
      stderr: "",
    });
    expect(check("packages/core/src/a.ts\n", "--policy", policy)).toEqual({
      code: 0,
      stdout: "no protected paths touched (1 files checked)\n",
      stderr: "",
    });
  });
});

describe("trellis gate protected-paths -z", () => {
  it("keeps a newline inside a name and prints the name JSON-quoted on one line", () => {
    expect(check(".agents/skills/a\nb/SKILL.md\0README.md\0", "-z")).toEqual({
      code: 1,
      stdout: `${HEADER}\n".agents/skills/a\\nb/SKILL.md" ← .agents/skills/*/SKILL.md\n`,
      stderr: "",
    });
  });

  it("takes names verbatim: a trailing \\r is not trimmed, so `P?`-style patterns see it", () => {
    expect(check("tools/x\r\0 README.md \0", "-z", ...NO_AGENT_PATHS)).toEqual({
      code: 1,
      stdout: `${HEADER}\n"tools/x\\r" ← tools/**\n`,
      stderr: "",
    });
  });

  it("counts records, not lines, when none is protected", () => {
    expect(check("README.md\0 docs/x.md \0a\nb.md\0", "-z", ...NO_AGENT_PATHS)).toEqual({
      code: 0,
      stdout: "no protected paths touched (3 files checked)\n",
      stderr: "",
    });
  });

  it("without -z rejects a NUL-separated list instead of reading it as one name", () => {
    expect(check("README.md\0tools/a.mjs\0.github/workflows/x.yml\0")).toEqual({
      code: 1,
      stdout: "",
      stderr: "protected-paths: the list holds a NUL byte; pass -z to read it NUL-separated\n",
    });
  });

  it("reads a line list without -z as before, splitting a name with a newline", () => {
    expect(check(".agents/skills/a\nb/SKILL.md\n", ...NO_AGENT_PATHS)).toEqual({
      code: 0,
      stdout: "no protected paths touched (2 files checked)\n",
      stderr: "",
    });
  });
});

// CI's `protected-paths` job runs Stage 0 until the CLI is promoted: both must print the same
// bytes and exit the same way on the same list, with the same (repo) policy.
describe.each(sharedLists)("same as Stage 0: $name", ({ nul, list }) => {
  it("identical exit code, stdout and stderr", () => {
    const args = ["--files-from", listFile(list), ...(nul ? ["-z"] : [])];
    const product = protectedPaths(args);
    expect(product.code === 0 || product.code === 1).toBe(true);
    expect(product).toEqual(run([STAGE0], args));
  });
});

describe("same as Stage 0 on errors", () => {
  it("an unreadable list, with and without -z", () => {
    for (const extra of [[], ["-z"]]) {
      const args = ["--files-from", "does-not-exist.txt", ...extra];
      const product = protectedPaths(args);
      expect(product.code).toBe(1);
      expect(product).toEqual(run([STAGE0], args));
    }
  });
});
