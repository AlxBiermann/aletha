// `discardUsageTail` with real git in temp repos: the stop hook's uncommitted `usage.jsonl` lines
// must not keep `ship` from checking out main or removing a merged ticket's worktree, and no other
// change may be lost on the way.
import { execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { configureScratchGit, initScratchGit } from "../../fixtures/git/scratch.ts";
import { usagePath } from "../lib/evidence-bundle.mjs";
import { finishMerged } from "./commands/ship-merge.mjs";
import { discardUsageTail, keptLines, removeTicketWorktree } from "./worktree.mjs";

const BRANCH = "agent/7-probe";
const USAGE = usagePath(7);
const LINE = '{"schema":1}\n';
const DISCARDED = `ship: discarded the uncommitted changes to ${USAGE}: they cannot reach the merged bundle`;

let base;
let repo;
let env;

function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, env, encoding: "utf8" });
}

/** git in `cwd` as `ship` hands it to `discardUsageTail` and `removeTicketWorktree`. */
function gitResult(args, cwd) {
  const result = spawnSync("git", args, { cwd, env, encoding: "utf8" });
  return { code: result.status, out: `${result.stdout}${result.stderr}` };
}

const gitAt = (cwd) => (args) => gitResult(args, cwd);

/** Commits the usage file with one line on the checked-out branch of `cwd`. */
function commitUsage(cwd) {
  mkdirSync(join(cwd, dirname(USAGE)), { recursive: true });
  writeFileSync(join(cwd, USAGE), LINE);
  git(cwd, "add", USAGE);
  git(cwd, "commit", "-qm", "chore(evidence): #7");
}

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "aletha-usage-tail-")));
  repo = join(base, "repo");
  mkdirSync(repo);
  env = {
    PATH: process.env.PATH,
    HOME: base,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "probe",
    GIT_AUTHOR_EMAIL: "probe@example.invalid",
    GIT_COMMITTER_NAME: "probe",
    GIT_COMMITTER_EMAIL: "probe@example.invalid",
  };
  initScratchGit({ cwd: repo, env, quiet: true, branch: "main" });
  writeFileSync(join(repo, "a.txt"), "a\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "main");
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

describe("the usage tail of a merged ticket", () => {
  it("is restored in a linked worktree, which ship then removes without --force", () => {
    const dir = join(base, "repo-worktrees", "7");
    git(repo, "worktree", "add", "-q", "-b", BRANCH, dir);
    commitUsage(dir);
    appendFileSync(join(dir, USAGE), LINE);
    expect(discardUsageTail(USAGE, gitAt(dir))).toBe(DISCARDED);
    expect(readFileSync(join(dir, USAGE), "utf8")).toBe(LINE);
    const lines = removeTicketWorktree({ main: repo, dir, branch: BRANCH, n: 7 }, gitResult);
    expect(lines[0]).toBe(`worktree removed: ${dir} (branch ${BRANCH} deleted)`);
    expect(existsSync(dir)).toBe(false);
  });

  it("is deleted when untracked, and every other change stays and still keeps the worktree", () => {
    const dir = join(base, "repo-worktrees", "7");
    git(repo, "worktree", "add", "-q", "-b", BRANCH, dir);
    mkdirSync(join(dir, dirname(USAGE)), { recursive: true });
    writeFileSync(join(dir, USAGE), LINE);
    writeFileSync(join(dir, dirname(USAGE), "notes.md"), "kept\n");
    writeFileSync(join(dir, "a.txt"), "changed\n");
    expect(discardUsageTail(USAGE, gitAt(dir))).toBe(DISCARDED);
    expect(existsSync(join(dir, USAGE))).toBe(false);
    expect(readFileSync(join(dir, dirname(USAGE), "notes.md"), "utf8")).toBe("kept\n");
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("changed\n");
    const lines = removeTicketWorktree({ main: repo, dir, branch: BRANCH, n: 7 }, gitResult);
    expect(lines[0]).toMatch(/^worktree kept: .*contains modified or untracked files/);
  });

  it("no longer blocks git checkout main in the main checkout, staged or not", () => {
    git(repo, "checkout", "-q", "-b", BRANCH);
    commitUsage(repo);
    appendFileSync(join(repo, USAGE), LINE);
    git(repo, "add", USAGE);
    appendFileSync(join(repo, USAGE), LINE);
    expect(gitResult(["checkout", "-q", "main"], repo).code).not.toBe(0);
    expect(discardUsageTail(USAGE, gitAt(repo))).toBe(DISCARDED);
    expect(gitResult(["checkout", "-q", "main"], repo)).toEqual({ code: 0, out: "" });
    expect(existsSync(join(repo, USAGE))).toBe(false);
  });

  it("leaves a checkout alone whose usage file has no uncommitted change", () => {
    commitUsage(repo);
    expect(discardUsageTail(USAGE, gitAt(repo))).toBeNull();
    expect(discardUsageTail(usagePath(8), gitAt(repo))).toBeNull();
    expect(git(repo, "status", "--porcelain")).toBe("");
  });

  it("deletes a newly added usage file the branch never committed", () => {
    git(repo, "checkout", "-q", "-b", BRANCH);
    mkdirSync(join(repo, dirname(USAGE)), { recursive: true });
    writeFileSync(join(repo, USAGE), LINE);
    git(repo, "add", USAGE);
    expect(discardUsageTail(USAGE, gitAt(repo))).toBe(DISCARDED);
    expect(existsSync(join(repo, USAGE))).toBe(false);
    expect(git(repo, "status", "--porcelain")).toBe("");
  });

  it("says so when git fails to discard, instead of claiming it did", () => {
    git(repo, "checkout", "-q", "-b", BRANCH);
    commitUsage(repo);
    appendFileSync(join(repo, USAGE), LINE);
    const failing = (args) =>
      args[0] === "checkout" ? { code: 1, out: "error: unable to write\n" } : gitResult(args, repo);
    expect(discardUsageTail(USAGE, failing)).toBe(
      `ship: could not discard the uncommitted changes to ${USAGE}: error: unable to write`,
    );
    expect(readFileSync(join(repo, USAGE), "utf8")).toBe(`${LINE}${LINE}`);
  });
});

describe("the removal commands ship prints", () => {
  /** Runs the shell command after `prefix` in `line`; returns its exit code. */
  function runPrinted(line, prefix) {
    expect(line.startsWith(prefix)).toBe(true);
    return spawnSync("sh", ["-c", line.slice(prefix.length)], { env, encoding: "utf8" }).status;
  }

  it("remove a worktree whose usage file has a tracked tail, by the human path's line", () => {
    const dir = join(base, "repo-worktrees", "7");
    git(repo, "worktree", "add", "-q", "-b", BRANCH, dir);
    commitUsage(dir);
    appendFileSync(join(dir, USAGE), LINE);
    const lines = keptLines({ main: repo, dir, branch: BRANCH, n: 7 });
    expect(runPrinted(lines[2], "  or by hand: ")).toBe(0);
    expect(existsSync(dir)).toBe(false);
  });

  it("remove a worktree whose usage file is untracked or staged, by the kept worktree's line", () => {
    for (const stage of [false, true]) {
      const dir = join(base, "repo-worktrees", `7-${String(stage)}`);
      git(repo, "worktree", "add", "-q", "-b", `${BRANCH}-${String(stage)}`, dir);
      mkdirSync(join(dir, dirname(USAGE)), { recursive: true });
      writeFileSync(join(dir, USAGE), LINE);
      if (stage) git(dir, "add", USAGE);
      const place = { main: repo, dir, branch: `${BRANCH}-${String(stage)}`, n: 7 };
      const lines = removeTicketWorktree(place, gitResult);
      expect(lines[0]).toMatch(/^worktree kept: .*contains modified or untracked files/);
      expect(runPrinted(lines[1], "  check it, then remove it: ")).toBe(0);
      expect(existsSync(dir)).toBe(false);
    }
  });
});

describe("ship's finish after the merge", () => {
  const prUrl = "https://github.com/example/app/pull/70";
  const board = { ensureStatus: () => null };
  const finish = (ops) => finishMerged({ board, n: 7, issueUrl: "", branch: BRANCH, prUrl }, ops);

  it("removes a linked worktree whose usage file got a line after the evidence commit", () => {
    const dir = join(base, "repo-worktrees", "7");
    git(repo, "worktree", "add", "-q", "-b", BRANCH, dir);
    commitUsage(dir);
    appendFileSync(join(dir, USAGE), LINE);
    const lines = [];
    const unexpected = () => {
      throw new Error("no git call in the checkout of a linked worktree");
    };
    const ops = { linked: () => true, gitOk: unexpected, git: unexpected, gitIn: gitResult };
    Object.assign(ops, { place: () => ({ main: repo, dir }), say: (line) => lines.push(line) });
    finish(ops);
    expect(lines.slice(0, 3)).toEqual([
      DISCARDED,
      `merged: ${prUrl}`,
      `worktree removed: ${dir} (branch ${BRANCH} deleted)`,
    ]);
    expect(existsSync(dir)).toBe(false);
  });

  it("checks out and pulls main in the main checkout, which then holds the merged file", () => {
    const origin = join(base, "origin.git");
    git(base, "clone", "-q", "--bare", repo, origin);
    configureScratchGit({ cwd: base, env, target: origin, bare: true });
    git(repo, "remote", "add", "origin", origin);
    git(repo, "checkout", "-q", "-b", BRANCH);
    commitUsage(repo);
    git(repo, "push", "-q", "origin", `${BRANCH}:main`);
    appendFileSync(join(repo, USAGE), LINE);
    const lines = [];
    const gitOk = (args) => {
      const result = gitResult(args, repo);
      if (result.code !== 0) throw new Error(result.out);
      return result.out;
    };
    const ops = { linked: () => false, gitOk, git: (args) => gitResult(args, repo) };
    Object.assign(ops, { gitIn: gitResult, place: () => ({ main: repo, dir: repo }) });
    finish({ ...ops, say: (line) => lines.push(line) });
    expect(lines).toEqual([DISCARDED, `merged: ${prUrl}`]);
    expect(git(repo, "branch", "--show-current").trim()).toBe("main");
    expect(readFileSync(join(repo, USAGE), "utf8")).toBe(LINE);
    expect(git(repo, "status", "--porcelain")).toBe("");
  });
});
