// `discardTelemetryTails` with real git in temp repos: uncommitted usage and rounds lines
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
import { roundsPath, usagePath } from "../lib/evidence-bundle.mjs";
import { finishMerged } from "./commands/ship-merge.mjs";
import { discardTelemetryTails, keptLines, removeTicketWorktree } from "./worktree.mjs";

const BRANCH = "agent/7-probe";
const USAGE = usagePath(7);
const ROUNDS = roundsPath(7);
const LINE = '{"schema":1}\n';
const discarded = (path) =>
  `ship: discarded the uncommitted changes to ${path}: they cannot reach the merged bundle`;

let base;
let repo;
let env;

function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, env, encoding: "utf8" });
}

/** git in `cwd` as `ship` hands it to `discardTelemetryTails` and `removeTicketWorktree`. */
function gitResult(args, cwd) {
  const result = spawnSync("git", args, { cwd, env, encoding: "utf8" });
  return { code: result.status, out: `${result.stdout}${result.stderr}`, stdout: result.stdout };
}

const gitAt = (cwd) => (args) => gitResult(args, cwd);

/** Commits one line per file on the checked-out branch of `cwd`. */
function commitFiles(cwd, ...files) {
  mkdirSync(join(cwd, dirname(USAGE)), { recursive: true });
  for (const file of files) writeFileSync(join(cwd, file), LINE);
  git(cwd, "add", ...files);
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

describe.each([USAGE, ROUNDS])("the tail of a merged ticket: %s", (file) => {
  it("is restored in a linked worktree, which ship then removes without --force", () => {
    const dir = join(base, "repo-worktrees", "7");
    git(repo, "worktree", "add", "-q", "-b", BRANCH, dir);
    commitFiles(dir, file);
    appendFileSync(join(dir, file), LINE);
    expect(discardTelemetryTails(7, gitAt(dir))).toEqual([discarded(file)]);
    expect(readFileSync(join(dir, file), "utf8")).toBe(LINE);
    const lines = removeTicketWorktree({ main: repo, dir, branch: BRANCH, n: 7 }, gitResult);
    expect(lines[0]).toBe(`worktree removed: ${dir} (branch ${BRANCH} deleted)`);
    expect(existsSync(dir)).toBe(false);
  });

  it("is deleted when untracked, and every other change stays and still keeps the worktree", () => {
    const dir = join(base, "repo-worktrees", "7");
    git(repo, "worktree", "add", "-q", "-b", BRANCH, dir);
    mkdirSync(join(dir, dirname(USAGE)), { recursive: true });
    writeFileSync(join(dir, file), LINE);
    writeFileSync(join(dir, dirname(USAGE), "notes.md"), "kept\n");
    writeFileSync(join(dir, "a.txt"), "changed\n");
    mkdirSync(join(dir, dirname(usagePath(8))), { recursive: true });
    writeFileSync(join(dir, roundsPath(8)), LINE);
    writeFileSync(join(dir, usagePath(8)), LINE);
    expect(discardTelemetryTails(7, gitAt(dir))).toEqual([discarded(file)]);
    expect(existsSync(join(dir, file))).toBe(false);
    expect(readFileSync(join(dir, roundsPath(8)), "utf8")).toBe(LINE);
    expect(readFileSync(join(dir, usagePath(8)), "utf8")).toBe(LINE);
    expect(readFileSync(join(dir, dirname(USAGE), "notes.md"), "utf8")).toBe("kept\n");
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("changed\n");
    const lines = removeTicketWorktree({ main: repo, dir, branch: BRANCH, n: 7 }, gitResult);
    expect(lines[0]).toMatch(/^worktree kept: .*contains modified or untracked files/);
  });

  it("no longer blocks git checkout main in the main checkout, staged or not", () => {
    git(repo, "checkout", "-q", "-b", BRANCH);
    commitFiles(repo, file);
    appendFileSync(join(repo, file), LINE);
    git(repo, "add", file);
    appendFileSync(join(repo, file), LINE);
    expect(gitResult(["checkout", "-q", "main"], repo).code).not.toBe(0);
    expect(discardTelemetryTails(7, gitAt(repo))).toEqual([discarded(file)]);
    expect(gitResult(["checkout", "-q", "main"], repo)).toEqual({ code: 0, out: "", stdout: "" });
    expect(existsSync(join(repo, file))).toBe(false);
  });

  it("discards a staged append even if the working copy matches HEAD", () => {
    git(repo, "checkout", "-q", "-b", BRANCH);
    commitFiles(repo, file);
    appendFileSync(join(repo, file), LINE);
    git(repo, "add", file);
    writeFileSync(join(repo, file), LINE);
    expect(discardTelemetryTails(7, gitAt(repo))).toEqual([discarded(file)]);
    expect(git(repo, "status", "--porcelain")).toBe("");
    git(repo, "checkout", "-q", "main");
    expect(existsSync(join(repo, file))).toBe(false);
  });

  it("preserves staged descendants and their unstaged edits instead of restoring over them", () => {
    const dir = join(base, "repo-worktrees", "7");
    git(repo, "worktree", "add", "-q", "-b", BRANCH, dir);
    commitFiles(dir, file);
    git(dir, "rm", "-q", file);
    mkdirSync(join(dir, file), { recursive: true });
    const child = join(file, "notes");
    writeFileSync(join(dir, child), "staged\n");
    git(dir, "add", child);
    writeFileSync(join(dir, child), "unstaged\n");
    expect(discardTelemetryTails(7, gitAt(dir))).toEqual([]);
    expect(git(dir, "show", `:${child}`)).toBe("staged\n");
    expect(readFileSync(join(dir, child), "utf8")).toBe("unstaged\n");
    rmSync(join(dir, file), { recursive: true });
    const lines = keptLines({ main: repo, dir, branch: BRANCH, n: 7 });
    expect(runPrinted(lines[2], "  or by hand: ")).not.toBe(0);
    expect(git(dir, "show", `:${child}`)).toBe("staged\n");
  });

  it("leaves unchanged and absent files alone", () => {
    commitFiles(repo, file);
    expect(discardTelemetryTails(7, gitAt(repo))).toEqual([]);
    expect(discardTelemetryTails(8, gitAt(repo))).toEqual([]);
    expect(git(repo, "status", "--porcelain")).toBe("");
  });

  it("deletes a newly added file the branch never committed, even with a later append", () => {
    git(repo, "checkout", "-q", "-b", BRANCH);
    mkdirSync(join(repo, dirname(file)), { recursive: true });
    writeFileSync(join(repo, file), LINE);
    git(repo, "add", file);
    appendFileSync(join(repo, file), LINE);
    expect(discardTelemetryTails(7, gitAt(repo))).toEqual([discarded(file)]);
    expect(existsSync(join(repo, file))).toBe(false);
    expect(git(repo, "status", "--porcelain")).toBe("");
  });

  it("never recursively cleans a directory at the file path", () => {
    mkdirSync(join(repo, file), { recursive: true });
    writeFileSync(join(repo, file, "notes.md"), "kept\n");
    expect(discardTelemetryTails(7, gitAt(repo))).toEqual([]);
    expect(readFileSync(join(repo, file, "notes.md"), "utf8")).toBe("kept\n");
  });

  it("reports a failed restore and still discards the other tail", () => {
    git(repo, "checkout", "-q", "-b", BRANCH);
    commitFiles(repo, USAGE, ROUNDS);
    for (const path of [USAGE, ROUNDS]) appendFileSync(join(repo, path), LINE);
    const failing = (args) =>
      args[0] === "checkout" && args.at(-1) === file
        ? { code: 1, out: "error: unable to write\n" }
        : gitResult(args, repo);
    const failure = `ship: could not discard the uncommitted changes to ${file}: error: unable to write`;
    expect(discardTelemetryTails(7, failing)).toEqual(
      file === USAGE ? [failure, discarded(ROUNDS)] : [discarded(USAGE), failure],
    );
    expect(readFileSync(join(repo, file), "utf8")).toBe(`${LINE}${LINE}`);
    expect(readFileSync(join(repo, file === USAGE ? ROUNDS : USAGE), "utf8")).toBe(LINE);
  });
});

/** Runs the shell command after `prefix` in `line`; returns its exit code. */
function runPrinted(line, prefix) {
  expect(line.startsWith(prefix)).toBe(true);
  return spawnSync("sh", ["-c", line.slice(prefix.length)], { env, encoding: "utf8" }).status;
}

it("discards both tails even when a successful git status warns on stderr", () => {
  commitFiles(repo, USAGE);
  appendFileSync(join(repo, USAGE), LINE);
  writeFileSync(join(repo, ROUNDS), LINE);
  const warningGit = (args) => {
    const result = gitResult(args, repo);
    if (args[0] === "status") result.out += "warning: unable to access global excludes file\n";
    return result;
  };
  expect(discardTelemetryTails(7, warningGit)).toEqual([discarded(USAGE), discarded(ROUNDS)]);
  expect(git(repo, "status", "--porcelain")).toBe("");
});

describe("the removal commands ship prints", () => {
  it("remove a worktree with both tracked tails by the human path's line", () => {
    const dir = join(base, "repo's worktrees", "7");
    git(repo, "worktree", "add", "-q", "-b", BRANCH, dir);
    commitFiles(dir, USAGE, ROUNDS);
    for (const file of [USAGE, ROUNDS]) appendFileSync(join(dir, file), LINE);
    const lines = keptLines({ main: repo, dir, branch: BRANCH, n: 7 });
    expect(runPrinted(lines[2], "  or by hand: ")).toBe(0);
    expect(existsSync(dir)).toBe(false);
  });

  it("leave unrelated changes intact and the worktree in place", () => {
    const dir = join(base, "repo-worktrees", "7");
    git(repo, "worktree", "add", "-q", "-b", BRANCH, dir);
    commitFiles(dir, USAGE);
    appendFileSync(join(dir, USAGE), LINE);
    writeFileSync(join(dir, ROUNDS), LINE);
    writeFileSync(join(dir, "a.txt"), "kept\n");
    const lines = keptLines({ main: repo, dir, branch: BRANCH, n: 7 });
    expect(runPrinted(lines[2], "  or by hand: ")).not.toBe(0);
    expect(readFileSync(join(dir, USAGE), "utf8")).toBe(LINE);
    expect(existsSync(join(dir, ROUNDS))).toBe(false);
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("kept\n");
  });

  it("remove untracked or staged files by the kept worktree's line", () => {
    for (const stage of [false, true]) {
      const dir = join(base, "repo-worktrees", `7-${String(stage)}`);
      git(repo, "worktree", "add", "-q", "-b", `${BRANCH}-${String(stage)}`, dir);
      mkdirSync(join(dir, dirname(USAGE)), { recursive: true });
      for (const file of [USAGE, ROUNDS]) {
        writeFileSync(join(dir, file), LINE);
        if (stage) git(dir, "add", file);
      }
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

  it("removes a linked worktree whose files got lines after the evidence commit", () => {
    const dir = join(base, "repo-worktrees", "7");
    git(repo, "worktree", "add", "-q", "-b", BRANCH, dir);
    commitFiles(dir, USAGE, ROUNDS);
    for (const file of [USAGE, ROUNDS]) appendFileSync(join(dir, file), LINE);
    const lines = [];
    const unexpected = () => {
      throw new Error("no git call in the checkout of a linked worktree");
    };
    const ops = { linked: () => true, gitOk: unexpected, git: unexpected, gitIn: gitResult };
    Object.assign(ops, { place: () => ({ main: repo, dir }), say: (line) => lines.push(line) });
    finish(ops);
    expect(lines.slice(0, 4)).toEqual([
      discarded(USAGE),
      discarded(ROUNDS),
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
    commitFiles(repo, USAGE, ROUNDS);
    git(repo, "push", "-q", "origin", `${BRANCH}:main`);
    for (const file of [USAGE, ROUNDS]) appendFileSync(join(repo, file), LINE);
    const lines = [];
    const gitOk = (args) => {
      const result = gitResult(args, repo);
      if (result.code !== 0) throw new Error(result.out);
      return result.out;
    };
    const ops = { linked: () => false, gitOk, git: (args) => gitResult(args, repo) };
    Object.assign(ops, { gitIn: gitResult, place: () => ({ main: repo, dir: repo }) });
    finish({ ...ops, say: (line) => lines.push(line) });
    expect(lines).toEqual([discarded(USAGE), discarded(ROUNDS), `merged: ${prUrl}`]);
    expect(git(repo, "branch", "--show-current").trim()).toBe("main");
    expect(readFileSync(join(repo, USAGE), "utf8")).toBe(LINE);
    expect(readFileSync(join(repo, ROUNDS), "utf8")).toBe(LINE);
    expect(git(repo, "status", "--porcelain")).toBe("");
  });
});
