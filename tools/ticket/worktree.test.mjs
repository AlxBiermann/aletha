import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { initScratchGit } from "../../fixtures/git/scratch.ts";
import {
  GIT_DIRS,
  finishPlan,
  keptLines,
  linkedWorktree,
  markerRoot,
  parseWorktrees,
  removeTicketWorktree,
  sessionLine,
  shellQuote,
  startHolderRefusal,
  startWorktree,
  worktreeDir,
  worktreeFor,
  worktreePlan,
} from "./worktree.mjs";

const PREFIX = "agent/";

let base;
let repo;
let env;

/** git in `cwd` with no inherited config or `GIT_*` variable; throws on failure. */
function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, env, encoding: "utf8" });
}

/** git in `cwd` as `removeTicketWorktree` and `startWorktree`'s `remove` get it. */
function gitResult(args, cwd) {
  const result = spawnSync("git", args, { cwd, env, encoding: "utf8" });
  return { code: result.status, out: `${result.stdout}${result.stderr}` };
}

function list() {
  return parseWorktrees(git(repo, "worktree", "list", "--porcelain", "-z"));
}

function branches() {
  return git(repo, "branch", "--format=%(refname:short)").trim().split("\n");
}

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "aletha-worktree-")));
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
  writeFileSync(join(repo, ".gitignore"), "node_modules/\n");
  writeFileSync(join(repo, "a.txt"), "a\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "main");
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

describe("worktree list", () => {
  it("parses main, linked, detached, locked and prunable worktrees and a path with spaces", () => {
    const spaced = join(base, "with space", "7");
    git(repo, "worktree", "add", "-q", "-b", `${PREFIX}7-probe`, spaced);
    git(repo, "worktree", "add", "-q", "--detach", join(base, "detached"));
    git(repo, "worktree", "add", "-q", "-b", "other", join(base, "locked"));
    git(repo, "worktree", "lock", "--reason", "kept on purpose", join(base, "locked"));
    git(repo, "worktree", "add", "-q", "-b", `${PREFIX}8-gone`, join(base, "gone"));
    rmSync(join(base, "gone"), { recursive: true });

    const parsed = list();
    const head = git(repo, "rev-parse", "HEAD").trim();
    // The main worktree comes first; git lists the linked ones in its own order.
    expect(parsed[0]).toMatchObject({ path: repo, main: true, branch: "main", head });
    const at = (path) => parsed.find((entry) => entry.path === path);
    expect(parsed).toHaveLength(5);
    expect(at(spaced)).toMatchObject({
      main: false,
      branch: `${PREFIX}7-probe`,
      head,
      locked: null,
    });
    expect(at(join(base, "detached"))).toMatchObject({
      branch: null,
      detached: true,
      prunable: null,
    });
    expect(at(join(base, "locked"))).toMatchObject({ branch: "other", locked: "kept on purpose" });
    expect(at(join(base, "gone"))).toMatchObject({
      branch: `${PREFIX}8-gone`,
      prunable: expect.stringContaining("gitdir file points to"),
    });
    expect(parsed.slice(1).every((entry) => !entry.main && !entry.bare)).toBe(true);
  });

  it("worktreeFor finds the worktree of a ticket's branch by its number only", () => {
    git(repo, "worktree", "add", "-q", "-b", `${PREFIX}70-other`, join(base, "70"));
    git(repo, "worktree", "add", "-q", "-b", `${PREFIX}7-probe`, join(base, "with space"));
    const parsed = list();
    expect(worktreeFor(parsed, PREFIX, 7)?.path).toBe(join(base, "with space"));
    expect(worktreeFor(parsed, PREFIX, 70)?.path).toBe(join(base, "70"));
    expect(worktreeFor(parsed, PREFIX, 9)).toBeNull();
    expect(worktreeFor(parsed, "feature/", 7)).toBeNull();
  });

  it("worktreeDir is the issue number under <name>-worktrees beside the main checkout", () => {
    expect(worktreeDir("/home/u/Develop/aletha", 163)).toBe("/home/u/Develop/aletha-worktrees/163");
    expect(worktreeDir(repo, 7)).toBe(join(base, "repo-worktrees", "7"));
  });

  it("plain start refuses a branch checked out in another worktree and names it", () => {
    const spaced = join(base, "with space");
    git(repo, "worktree", "add", "-q", "-b", `${PREFIX}7-probe`, spaced);
    const parsed = list();
    const here = { list: parsed, prefix: PREFIX, n: 7 };
    expect(startHolderRefusal({ ...here, current: spaced })).toBeNull();
    expect(startHolderRefusal({ ...here, n: 9, current: repo })).toBeNull();
    expect(startHolderRefusal({ ...here, current: repo })).toEqual({
      cause: `#7 has a worktree at ${spaced}`,
      next: `continue there (cd '${spaced}'), or remove it: git worktree remove '${spaced}'`,
    });
    // Held by the main checkout, asked from a linked worktree: switch it, never remove it.
    git(spaced, "switch", "-q", "--detach");
    git(repo, "switch", "-q", `${PREFIX}7-probe`);
    expect(startHolderRefusal({ ...here, list: list(), current: spaced })?.next).toBe(
      `continue there (cd ${repo}), or switch it to main: git -C ${repo} switch main`,
    );
  });

  it("block's marker goes into the worktree that holds the ticket's branch, unless it is gone", () => {
    git(repo, "worktree", "add", "-q", "-b", `${PREFIX}7-probe`, join(base, "seven"));
    git(repo, "worktree", "add", "-q", "-b", `${PREFIX}8-gone`, join(base, "gone"));
    rmSync(join(base, "gone"), { recursive: true });
    const parsed = list();
    expect(markerRoot(parsed, PREFIX, 7, "/here")).toBe(join(base, "seven"));
    expect(markerRoot(parsed, PREFIX, 8, "/here")).toBe("/here");
    expect(markerRoot(parsed, PREFIX, 9, "/here")).toBe("/here");
  });

  it("a linked worktree is told apart from the main checkout, also from a subdirectory", () => {
    const linked = join(base, "seven");
    git(repo, "worktree", "add", "-q", "-b", `${PREFIX}7-probe`, linked);
    mkdirSync(join(linked, "sub"));
    expect(linkedWorktree(git(repo, ...GIT_DIRS))).toBe(false);
    expect(linkedWorktree(git(linked, ...GIT_DIRS))).toBe(true);
    expect(linkedWorktree(git(join(linked, "sub"), ...GIT_DIRS))).toBe(true);
  });

  it("a branch held by a deleted worktree refuses with git worktree prune", () => {
    git(repo, "worktree", "add", "-q", "-b", `${PREFIX}7-probe`, join(base, "gone"));
    rmSync(join(base, "gone"), { recursive: true });
    const refusal = startHolderRefusal({ list: list(), prefix: PREFIX, n: 7, current: repo });
    expect(refusal?.cause).toBe(
      `#7's branch ${PREFIX}7-probe is still checked out in the deleted worktree ${join(base, "gone")}`,
    );
    expect(refusal?.next).toContain("git worktree prune");
  });

  it("worktreePlan adds, resumes, or refuses a directory that belongs to something else", () => {
    const dir = worktreeDir(repo, 7);
    const plan = (n = 7) =>
      worktreePlan({
        list: list(),
        prefix: PREFIX,
        n,
        dir: worktreeDir(repo, n),
        dirExists: existsSync(worktreeDir(repo, n)),
      });
    expect(plan()).toEqual({ dir, create: true });

    git(repo, "worktree", "add", "-q", "--detach", dir);
    expect(plan()).toEqual({ dir, create: false });
    git(dir, "switch", "-q", "-c", `${PREFIX}7-probe`);
    expect(plan()).toEqual({ dir, create: false });

    // #7's directory used for #8: the branch is held elsewhere for 7's sake, the dir for 8's.
    const eight = worktreeDir(repo, 8);
    git(repo, "worktree", "add", "-q", "-b", "unrelated", eight);
    expect(plan(8).refusal).toEqual({
      cause: `${eight} is a worktree on unrelated, not on #8's branch`,
      next: `finish that work and remove it (git worktree remove ${eight}), then start again`,
    });
    const nine = worktreeDir(repo, 9);
    mkdirSync(nine);
    expect(plan(9).refusal?.cause).toBe(`${nine} exists and is not a worktree of this repository`);
    const ten = worktreeDir(repo, 10);
    git(repo, "worktree", "add", "-q", "--detach", ten);
    rmSync(ten, { recursive: true });
    expect(plan(10).refusal?.cause).toBe(
      `${ten} is registered as a worktree whose directory is gone`,
    );

    // #11's branch checked out in the main checkout (or anywhere but its directory): refused.
    git(repo, "switch", "-q", "-c", `${PREFIX}11-here`);
    expect(plan(11).refusal?.cause).toBe(`#11 has a worktree at ${repo}`);
  });

  it("the worktree session line goes through the launcher under the App, quoting the path", () => {
    expect(sessionLine("/w/aletha-worktrees/7", "app")).toBe(
      "next: cd /w/aletha-worktrees/7 && node tools/identity/agent-session.mjs -- <omp|claude>",
    );
    expect(sessionLine("/w/my trees/7", "shared")).toBe("next: cd '/w/my trees/7' && <omp|claude>");
    expect(shellQuote("it's")).toBe("'it'\\''s'");
  });
});

describe("finish plan", () => {
  it("never checks out main in a linked worktree; the main checkout behaves as before", () => {
    expect(finishPlan({ linked: false, merged: true })).toEqual({
      checkoutMain: true,
      pullMain: true,
      deleteBranch: true,
      removeWorktree: false,
      keepWorktree: false,
    });
    expect(finishPlan({ linked: false, merged: false })).toEqual({
      checkoutMain: true,
      pullMain: false,
      deleteBranch: false,
      removeWorktree: false,
      keepWorktree: false,
    });
    expect(finishPlan({ linked: true, merged: true })).toEqual({
      checkoutMain: false,
      pullMain: false,
      deleteBranch: false,
      removeWorktree: true,
      keepWorktree: false,
    });
    expect(finishPlan({ linked: true, merged: false })).toEqual({
      checkoutMain: false,
      pullMain: false,
      deleteBranch: false,
      removeWorktree: false,
      keepWorktree: true,
    });
  });

  it("removes a clean worktree (ignored files included) and then its branch", () => {
    const dir = join(base, "repo-worktrees", "7");
    const branch = `${PREFIX}7-probe`;
    git(repo, "worktree", "add", "-q", "-b", branch, dir);
    mkdirSync(join(dir, "node_modules", "x"), { recursive: true });
    writeFileSync(join(dir, "node_modules", "x", "index.js"), "");
    const lines = removeTicketWorktree({ main: repo, dir, branch, n: 7 }, gitResult);
    expect(lines).toEqual([
      `worktree removed: ${dir} (branch ${branch} deleted)`,
      `  the session that worked here has lost its directory, and with it its stop hook and command guard: end it; new work starts in a new session from the main checkout ${repo}`,
    ]);
    expect(existsSync(dir)).toBe(false);
    expect(list().map((entry) => entry.path)).toEqual([repo]);
    expect(branches()).toEqual(["main"]);
  });

  it("keeps a dirty or a locked worktree and names it with the commands that remove it", () => {
    const dir = join(base, "repo-worktrees", "7");
    const branch = `${PREFIX}7-probe`;
    git(repo, "worktree", "add", "-q", "-b", branch, dir);
    writeFileSync(join(dir, "a.txt"), "changed\n");
    const dirty = removeTicketWorktree({ main: repo, dir, branch, n: 7 }, gitResult);
    expect(dirty[0]).toMatch(
      new RegExp(`^worktree kept: ${dir}: fatal: .*contains modified or untracked files`),
    );
    expect(dirty[1]).toBe(
      `  check it, then remove it: (cd ${dir} && for file in .aletha/evidence/7/usage.jsonl .aletha/evidence/7/rounds.jsonl; do children=$(git ls-files -- "$file/*") && [ -z "$children" ] && [ ! -d "$file" ] || exit 1; if git cat-file -e "HEAD:$file" 2>/dev/null; then git checkout -q HEAD -- "$file"; else git rm -q -f --cached --ignore-unmatch -- "$file" && git clean -q -f -- "$file"; fi || exit 1; done) && git -C ${repo} worktree remove ${dir} && git -C ${repo} branch -D ${branch}`,
    );
    expect(existsSync(join(dir, "a.txt"))).toBe(true);

    git(dir, "checkout", "-q", "--", "a.txt");
    git(repo, "worktree", "lock", "--reason", "in use", dir);
    const locked = removeTicketWorktree({ main: repo, dir, branch, n: 7 }, gitResult);
    expect(locked[0]).toContain(
      `worktree kept: ${dir}: fatal: cannot remove a locked working tree, lock reason: in use`,
    );
    expect(existsSync(dir)).toBe(true);
    expect(branches()).toContain(branch);
  });

  it("the human path keeps the worktree and says how to remove it after the merge", () => {
    const lines = keptLines({
      main: "/w/aletha",
      dir: "/w/aletha-worktrees/7",
      branch: "agent/7-x",
      n: 7,
    });
    expect(lines).toEqual([
      "worktree kept: /w/aletha-worktrees/7",
      "  after the merge, run node tools/ticket.mjs ship there again: it marks #7 Done and removes the worktree and agent/7-x",
      '  or by hand: (cd /w/aletha-worktrees/7 && for file in .aletha/evidence/7/usage.jsonl .aletha/evidence/7/rounds.jsonl; do children=$(git ls-files -- "$file/*") && [ -z "$children" ] && [ ! -d "$file" ] || exit 1; if git cat-file -e "HEAD:$file" 2>/dev/null; then git checkout -q HEAD -- "$file"; else git rm -q -f --cached --ignore-unmatch -- "$file" && git clean -q -f -- "$file"; fi || exit 1; done) && git -C /w/aletha worktree remove /w/aletha-worktrees/7 && git -C /w/aletha branch -D agent/7-x',
    ]);
  });
});

describe("start --worktree rollback", () => {
  /** `startWorktree`'s ops over real git; `fail` names the step that throws. */
  function ops(calls, fail = null) {
    const step =
      (name, effect = () => {}) =>
      (dir) => {
        calls.push(name);
        effect(dir);
        if (fail === name) throw new Error(`${name} failed`);
      };
    return {
      add: step("add", (dir) => git(repo, "worktree", "add", "-q", "--detach", dir, "HEAD")),
      install: step("install", (dir) => mkdirSync(join(dir, "node_modules"))),
      start: step("start"),
      remove: (dir) => {
        calls.push("remove");
        return gitResult(["worktree", "remove", dir], repo);
      },
    };
  }

  it("adds, installs and starts in that order and removes nothing on success", () => {
    const dir = worktreeDir(repo, 7);
    const calls = [];
    startWorktree({ dir, create: true }, ops(calls));
    expect(calls).toEqual(["add", "install", "start"]);
    expect(list().map((entry) => entry.path)).toEqual([repo, dir]);
  });

  it("removes a worktree it created when install or start fails, and rethrows", () => {
    for (const fail of ["install", "start"]) {
      const dir = worktreeDir(repo, 7);
      const calls = [];
      expect(() => startWorktree({ dir, create: true }, ops(calls, fail))).toThrow(
        `${fail} failed\nworktree removed again: ${dir}`,
      );
      expect(calls.at(-1)).toBe("remove");
      expect(existsSync(dir)).toBe(false);
      expect(list().map((entry) => entry.path)).toEqual([repo]);
    }
  });

  it("keeps a worktree it resumed when start fails", () => {
    const dir = worktreeDir(repo, 7);
    git(repo, "worktree", "add", "-q", "--detach", dir);
    const calls = [];
    expect(() => startWorktree({ dir, create: false }, ops(calls, "start"))).toThrow(
      "start failed",
    );
    expect(calls).toEqual(["install", "start"]);
    expect(existsSync(dir)).toBe(true);
  });

  it("names a worktree it could not remove (never --force) next to the failure", () => {
    const dir = worktreeDir(repo, 7);
    const calls = [];
    const failing = ops(calls, "start");
    failing.start = (path) => {
      writeFileSync(join(path, "left-behind.txt"), "x\n");
      throw new Error("start failed");
    };
    expect(() => startWorktree({ dir, create: true }, failing)).toThrow(
      new RegExp(
        `^start failed\\nalso: could not remove ${dir}: fatal: .*contains modified or untracked files`,
      ),
    );
    expect(existsSync(join(dir, "left-behind.txt"))).toBe(true);
  });
});
