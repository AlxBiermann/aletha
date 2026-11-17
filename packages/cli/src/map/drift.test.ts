import { spawnSync } from "node:child_process";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const BIN = join(REPO_ROOT, "packages/cli/src/bin.ts");
const MAP = ".agents/skills/verify-demo/features/greet.md";
const COVERED = "src/greet/index.js";
const UNCOVERED = "src/other.js";

// Git variables set by a calling hook (GIT_DIR, GIT_INDEX_FILE) would point git at this repo.
const ENV = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
  GIT_AUTHOR_NAME: "trellis-test",
  GIT_AUTHOR_EMAIL: "trellis-test@example.invalid",
  GIT_COMMITTER_NAME: "trellis-test",
  GIT_COMMITTER_EMAIL: "trellis-test@example.invalid",
};

const repos: string[] = [];
afterEach(() => {
  for (const dir of repos.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): void {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    env: ENV,
  });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
}

/**
 * A throwaway repo from `fixtures/feature-map/repo` (map `greet.md` covers `src/greet/**`): a base
 * commit on `main` with one covered and one uncovered file, then branch `feature` checked out.
 */
function tempRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "trellis-drift-"));
  repos.push(dir);
  cpSync(join(REPO_ROOT, "fixtures/feature-map/repo"), dir, { recursive: true });
  mkdirSync(join(dir, "src/greet"), { recursive: true });
  writeFileSync(join(dir, COVERED), "export const greet = (name) => `Hello, ${name}!`;\n");
  writeFileSync(join(dir, UNCOVERED), "export const other = 1;\n");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  git(dir, "switch", "-q", "-c", "feature");
  return dir;
}

/** Appends a line to each file and commits the change on the current branch. */
function commitChange(dir: string, ...files: string[]): void {
  for (const file of files) appendFileSync(join(dir, file), "// changed\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", `change ${files.join(", ")}`);
}

function drift(cwd: string, ...args: string[]) {
  const result = spawnSync(process.execPath, [BIN, "map", "drift", ...args], {
    cwd,
    encoding: "utf8",
    env: ENV,
  });
  return { code: result.status, out: result.stdout + result.stderr };
}

describe("trellis map drift", () => {
  it("exits 1 naming the map and the path when a covered file changed without its map", () => {
    const repo = tempRepo();
    commitChange(repo, COVERED, UNCOVERED);
    const { code, out } = drift(repo, "--base", "main");
    expect(out).toBe(
      [
        `${MAP}: covered files changed since main, the map did not`,
        `  ${COVERED}`,
        "  fix: update the map, drive the feature again, set `last_verified`",
        "map drift: 1 of 1 map file(s) drifted",
        "",
      ].join("\n"),
    );
    expect(code).toBe(1);
  });

  it("exits 0 when a covered file and its map changed", () => {
    const repo = tempRepo();
    commitChange(repo, COVERED, MAP);
    expect(drift(repo, "--base", "main")).toEqual({
      code: 0,
      out: "map drift ok: 1 map file(s), 2 changed file(s) since main\n",
    });
  });

  it("exits 0 when only a file outside every covers changed", () => {
    const repo = tempRepo();
    commitChange(repo, UNCOVERED);
    expect(drift(repo, "--base", "main")).toEqual({
      code: 0,
      out: "map drift ok: 1 map file(s), 1 changed file(s) since main\n",
    });
  });

  it("works from a subdirectory and compares against the merge base", () => {
    const repo = tempRepo();
    commitChange(repo, COVERED);
    git(repo, "switch", "-q", "main");
    commitChange(repo, MAP);
    git(repo, "switch", "-q", "feature");
    const { code, out } = drift(join(repo, "src"), "--base", "main");
    expect(out).toContain(`${MAP}: covered files changed since main`);
    expect(code).toBe(1);
  });

  it("exits 1 with git's message for an unknown base and outside a git repo", () => {
    const repo = tempRepo();
    const unknown = drift(repo, "--base", "nope");
    expect(unknown.out).toMatch(/^map drift: `git diff .*nope\.\.\.HEAD.*` failed: /);
    expect(unknown.code).toBe(1);
    const plain = mkdtempSync(join(tmpdir(), "trellis-drift-"));
    repos.push(plain);
    const outside = drift(plain, "--base", "main");
    expect(outside.out).toMatch(/^map drift: `git rev-parse --show-toplevel` failed: /);
    expect(outside.code).toBe(1);
  });

  it("exits 1 when a map's covers cannot be read, and without --base", () => {
    const repo = tempRepo();
    writeFileSync(join(repo, MAP), "---\ncovers: []\n---\n");
    const { code, out } = drift(repo, "--base", "main");
    expect(out).toContain(`map drift: cannot read covers of ${MAP}`);
    expect(out).toContain(`${MAP}:2 covers: `);
    expect(code).toBe(1);
    expect(drift(repo).code).toBe(1);
  });
});
