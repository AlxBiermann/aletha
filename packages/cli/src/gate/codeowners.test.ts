import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parsePolicy, renderCodeowners, unownedProtectedFiles } from "@aletha/core";
import { afterAll, describe, expect, it } from "vitest";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const BIN = resolve(import.meta.dirname, "../bin.ts");
const POLICY = "fixtures/codeowners/policy.json";
const POLICY_FILE = join(REPO_ROOT, POLICY);
const EXPECTED = readFileSync(join(REPO_ROOT, "fixtures/codeowners/CODEOWNERS"), "utf8");
const UNOWNED =
  ": a case variant of a protected name inside agentPaths, unowned in CODEOWNERS; rename it to the pattern's case or move it out of agentPaths";

const SCRATCH = mkdtempSync(join(tmpdir(), "aletha-codeowners-"));
afterAll(() => {
  rmSync(SCRATCH, { recursive: true, force: true });
});

/** The environment without inherited `GIT_*` variables or user git config. */
const ENV: NodeJS.ProcessEnv = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};

/** Runs `git <args>` in `dir` with `input` on stdin; returns its stdout. */
function git(dir: string, args: string[], input = ""): string {
  const result = spawnSync("git", args, { cwd: dir, env: ENV, encoding: "utf8", input });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
}

/** A fresh, empty git work tree in the scratch directory; returns its path. */
function workTree(name: string): string {
  const dir = join(SCRATCH, name);
  mkdirSync(dir);
  git(dir, ["init", "-q"]);
  return dir;
}

/** Runs `aletha gate codeowners <args>` in `cwd` (default: the repo root), `extra` added to its environment. */
function codeowners(args: string[], cwd = REPO_ROOT, extra: NodeJS.ProcessEnv = {}) {
  const result = spawnSync(process.execPath, [BIN, "gate", "codeowners", ...args], {
    cwd,
    env: { ...ENV, ...extra },
    encoding: "utf8",
  });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** Writes `content` to the file `name` under `dir` and returns its path. */
function scratch(name: string, content: string, dir = SCRATCH): string {
  const file = join(dir, name);
  writeFileSync(file, content);
  return file;
}

describe("aletha gate codeowners", () => {
  // `--check` lists the working directory's files: an empty work tree, so only the file decides.
  const empty = workTree("empty");
  const check = (file: string) => codeowners(["--policy", POLICY_FILE, "--check", file], empty);

  it("prints the rendering of the policy", () => {
    expect(codeowners(["--policy", POLICY])).toEqual({ code: 0, stdout: EXPECTED, stderr: "" });
  });

  it("prints the rendering outside a git work tree: only --check lists files", () => {
    expect(codeowners(["--policy", POLICY_FILE], SCRATCH)).toEqual({
      code: 0,
      stdout: EXPECTED,
      stderr: "",
    });
  });

  it("--check accepts a file equal to the rendering", () => {
    const file = scratch("CODEOWNERS", EXPECTED);
    expect(check(file)).toEqual({ code: 0, stdout: `codeowners ok: ${file}\n`, stderr: "" });
  });

  it("--check names the first differing line, both versions and the fix", () => {
    const file = scratch("stale", EXPECTED.replace("/docs/**\n", "/docs/** @someone\n"));
    const line = EXPECTED.split("\n").indexOf("/docs/**") + 1;
    expect(check(file)).toEqual({
      code: 1,
      stdout: "",
      stderr: [
        `codeowners: ${file} differs from the rendering of ${POLICY_FILE} at line ${String(line)}`,
        '  expected: "/docs/**"',
        '  found:    "/docs/** @someone"',
        `  fix: aletha gate codeowners --policy ${POLICY_FILE} > ${file}`,
        "",
      ].join("\n"),
    });
  });

  it("--check names an appended line against the end of the rendering", () => {
    const file = scratch("appended", `${EXPECTED}/docs/ @someone\n`);
    const result = check(file);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(`at line ${String(EXPECTED.split("\n").length)}\n`);
    expect(result.stderr).toContain('  expected: ""\n  found:    "/docs/ @someone"\n');
  });

  it("--check fails on a missing file", () => {
    const result = check(join(SCRATCH, "missing"));
    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/^codeowners: ENOENT/);
  });

  it("--check refuses a symlink, even to a file equal to the rendering, and a directory", () => {
    scratch("real", EXPECTED);
    const link = join(SCRATCH, "link");
    symlinkSync("real", link);
    for (const file of [link, SCRATCH]) {
      expect(check(file)).toEqual({
        code: 1,
        stdout: "",
        stderr: `codeowners: ${file} must be a regular file, not a symlink or directory\n`,
      });
    }
  });

  it("--check refuses outside a git work tree, where it cannot list the files", () => {
    const file = scratch("current", EXPECTED);
    const result = codeowners(["--policy", POLICY_FILE, "--check", file], SCRATCH);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toMatch(
      /^codeowners: cannot list the tree's files \(fatal: not a git repository[^\n]*\); run it in the repository\n$/,
    );
  });

  it("--check refuses below the work tree's top level, where git lists other names", () => {
    const dir = workTree("below");
    mkdirSync(join(dir, "docs"));
    const file = scratch("CODEOWNERS", EXPECTED, dir);
    expect(codeowners(["--policy", POLICY_FILE, "--check", file], join(dir, "docs"))).toEqual({
      code: 1,
      stdout: "",
      stderr:
        "codeowners: --check lists a work tree from its top level; the working directory is docs/ below it\n",
    });
  });

  it("--check lists the work tree around it, not the one GIT_DIR names", () => {
    const other = workTree("other");
    const dir = workTree("hooked");
    mkdirSync(join(dir, "packages/x/Scripts"), { recursive: true });
    scratch("packages/x/Scripts/a.mjs", "x\n", dir);
    const file = scratch("CODEOWNERS", EXPECTED, dir);
    const hook = { GIT_DIR: join(other, ".git"), GIT_WORK_TREE: other };
    expect(codeowners(["--policy", POLICY_FILE, "--check", file], dir, hook)).toEqual({
      code: 1,
      stdout: "",
      stderr: `packages/x/Scripts/a.mjs ← **/scripts/**${UNOWNED}\n`,
    });
  });
});

describe("aletha gate codeowners: the policy", () => {
  it("refuses a policy without the code-owner keys", () => {
    expect(codeowners(["--policy", "fixtures/protected-paths/repo/.aletha/policy.json"])).toEqual({
      code: 1,
      stdout: "",
      stderr:
        "codeowners: cannot render fixtures/protected-paths/repo/.aletha/policy.json\n" +
        "  (root): codeOwner and agentPaths are required to render CODEOWNERS\n",
    });
  });

  it("refuses a pattern CODEOWNERS cannot express, naming its index", () => {
    const policy = JSON.parse(readFileSync(POLICY_FILE, "utf8")) as { agentPaths: string[] };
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
    const policy = JSON.parse(readFileSync(POLICY_FILE, "utf8")) as object;
    const file = scratch("no-owner.json", JSON.stringify({ ...policy, codeOwner: undefined }));
    expect(codeowners(["--policy", file])).toEqual({
      code: 1,
      stdout: "",
      stderr: `policy invalid: ${file}\n  codeOwner: required with agentPaths\n`,
    });
  });
});

// The cases Stage 0's `unownedProtectedLines` passes too (tools/gate/checks/codeowners.test.mjs).
interface UnownedCase {
  readonly name: string;
  readonly set?: object;
  readonly unset?: string[];
  readonly files: string[];
  readonly hits: string[];
}
const unowned = JSON.parse(
  readFileSync(join(REPO_ROOT, "fixtures/codeowners/unowned.json"), "utf8"),
) as { policy: string; set: object; suffix: string; cases: UnownedCase[] };

/** The policy the fixture names with the shared lists and a case's own, without the keys it unsets. */
function casePolicy({ set = {}, unset = [] }: Pick<UnownedCase, "set" | "unset"> = {}): object {
  const base = readFileSync(join(REPO_ROOT, "fixtures/codeowners", unowned.policy), "utf8");
  const input = { ...(JSON.parse(base) as object), ...unowned.set, ...set };
  return Object.fromEntries(Object.entries(input).filter(([key]) => !unset.includes(key)));
}

/**
 * A work tree whose index holds an empty blob at each of `files`, with `policy` and its rendering
 * on disk. The names live in the index only, so two that differ by case, and one a file system
 * would fold, stay apart on every platform.
 */
function indexedTree(name: string, files: readonly string[], policy: object): string {
  const dir = workTree(name);
  git(dir, ["config", "core.ignorecase", "false"]);
  const blob = git(dir, ["hash-object", "-w", "--stdin"]).trim();
  const entries = files.map((file) => `100644 ${blob}\t${file}\0`).join("");
  git(dir, ["update-index", "-z", "--index-info"], entries);
  scratch("policy.json", JSON.stringify(policy), dir);
  scratch("CODEOWNERS", renderCodeowners(parsePolicy(policy)), dir);
  return dir;
}

describe("aletha gate codeowners --check on the shared unowned cases", () => {
  const rendering = unowned.cases.filter((shared) => shared.unset === undefined);

  it("the fixture's line ending is the one the command prints", () => {
    expect(unowned.suffix).toBe(UNOWNED);
    expect(rendering.length).toBeGreaterThan(4);
  });

  it.each(rendering)("case variant: $name", (shared) => {
    const index = rendering.findIndex(({ name }) => name === shared.name);
    const dir = indexedTree(`case-${String(index)}`, shared.files, casePolicy(shared));
    const result = codeowners(["--policy", "policy.json", "--check", "CODEOWNERS"], dir);
    // The command prints in the order of the sorted names; the fixture keeps its files' order.
    const lines = shared.hits.map((hit) => `${hit}${UNOWNED}\n`).sort();
    const printed = result.stderr.split(/(?<=\n)/).filter((line) => line !== "");
    expect({ ...result, stderr: printed.sort() }).toEqual(
      lines.length === 0
        ? { code: 0, stdout: "codeowners ok: CODEOWNERS\n", stderr: [] }
        : { code: 1, stdout: "", stderr: lines },
    );
  });

  it("case variant: a policy without agentPaths has none, and cannot be rendered to check", () => {
    const cases = unowned.cases.filter((shared) => shared.unset !== undefined);
    expect(cases).toHaveLength(1);
    for (const shared of cases) {
      expect(shared.hits).toEqual([]);
      expect(unownedProtectedFiles(shared.files, parsePolicy(casePolicy(shared)))).toEqual([]);
    }
  });

  it("case variant: an untracked file is refused, an ignored one is not judged", () => {
    const dir = indexedTree("untracked", [], casePolicy());
    mkdirSync(join(dir, "docs/x"), { recursive: true });
    scratch("docs/x/agents.md", "x\n", dir);
    const args = ["--policy", "policy.json", "--check", "CODEOWNERS"];
    expect(codeowners(args, dir)).toEqual({
      code: 1,
      stdout: "",
      stderr: `docs/x/agents.md ← **/AGENTS.md${UNOWNED}\n`,
    });
    scratch(".gitignore", "agents.md\n", dir);
    expect(codeowners(args, dir).stdout).toBe("codeowners ok: CODEOWNERS\n");
  });

  it("case variant: hits come sorted by name, tracked and untracked together", () => {
    const dir = indexedTree("sorted", ["packages/x/Scripts/a.mjs", "docs/PRD.md"], casePolicy());
    mkdirSync(join(dir, "docs/x"), { recursive: true });
    scratch("docs/x/agents.md", "x\n", dir);
    const result = codeowners(["--policy", "policy.json", "--check", "CODEOWNERS"], dir);
    expect(result.stderr).toBe(
      [
        `docs/PRD.md ← docs/prd.md${UNOWNED}\n`,
        `docs/x/agents.md ← **/AGENTS.md${UNOWNED}\n`,
        `packages/x/Scripts/a.mjs ← **/scripts/**${UNOWNED}\n`,
      ].join(""),
    );
  });

  it("case variant: a stale file is reported first, the tree only for a current one", () => {
    const dir = indexedTree("stale-first", ["docs/PRD.md"], casePolicy());
    scratch("CODEOWNERS", "* @someone\n", dir);
    const result = codeowners(["--policy", "policy.json", "--check", "CODEOWNERS"], dir);
    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/^codeowners: CODEOWNERS differs from the rendering/);
    expect(result.stderr).not.toContain("case variant");
  });
});
