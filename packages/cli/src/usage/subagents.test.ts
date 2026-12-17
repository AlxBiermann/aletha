import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseUsageFile, sessionUsage } from "@aletha/core";
import { afterEach, describe, expect, it } from "vitest";
import { initScratchGit } from "../testing/index.ts";
import { recordSessions } from "./record.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const FIXTURE = join(REPO_ROOT, "fixtures/hook/repo");
const OMP = readFileSync(join(REPO_ROOT, "fixtures/usage/omp-session.jsonl"), "utf8");
const BUNDLE_USAGE = ".aletha/evidence/7/usage.jsonl";
const NOW = new Date("2026-12-08T12:00:00.000Z");
/** Before any branch of a test exists. */
const LONG_AGO = new Date("2020-01-01T00:00:00.000Z");
/** Tests here run git as a child process. */
const SLOW = { timeout: 30_000 };

// Inherited GIT_* variables (a calling hook's GIT_DIR) would point git at this repo.
const ENV = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
  GIT_AUTHOR_NAME: "aletha-test",
  GIT_AUTHOR_EMAIL: "aletha-test@example.invalid",
  GIT_COMMITTER_NAME: "aletha-test",
  GIT_COMMITTER_EMAIL: "aletha-test@example.invalid",
};

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temp(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    env: ENV,
  });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
}

/** The layout of this repo: a main checkout and linked worktrees named after their tickets. */
interface Layout {
  readonly home: string;
  readonly main: string;
  /** Ticket 7's worktree, where `usage record` runs. */
  readonly root: string;
  /** Ticket 74's worktree. */
  readonly other: string;
}

/** `fixtures/hook/repo` (prefix `bot/`) as `<base>/aletha`, with worktrees for tickets 7 and 74. */
function layout(): Layout {
  const base = temp("aletha-subagents-");
  const main = join(base, "aletha");
  cpSync(FIXTURE, main, { recursive: true });
  initScratchGit({ cwd: main, env: ENV, quiet: true, branch: "main" });
  git(main, "add", "-A");
  git(main, "commit", "-q", "-m", "base");
  const root = join(base, "aletha-worktrees/7");
  const other = join(base, "aletha-worktrees/74");
  git(main, "worktree", "add", "-q", "-b", "bot/7-probe", root);
  git(main, "worktree", "add", "-q", "-b", "bot/74-other", other);
  return { home: temp("aletha-home-"), main, root, other };
}

/** Where an omp session ran, when it began, and the paths its tool calls name, in order. */
interface Run {
  readonly cwd: string;
  readonly start?: Date;
  readonly calls?: readonly string[];
}

/**
 * The omp fixture as session `id` at `path` below omp's sessions folder: a header with `cwd`,
 * `timestamp` and, below a top-level folder, `parentSession`, then the fixture's entries at that
 * time, then one assistant message per call, a `bash` call whose command names the path.
 */
function ompSession(home: string, path: string, id: string, run: Run): string {
  const sessions = join(home, ".omp/agent/sessions");
  const timestamp = (run.start ?? new Date()).toISOString();
  const depth = path.split("/").length;
  const parent = depth > 2 ? { parentSession: `${join(sessions, dirname(path))}.jsonl` } : {};
  const header = { type: "session", version: 3, id, timestamp, cwd: run.cwd, ...parent };
  const entries = OMP.split("\n")
    .slice(1)
    .filter((line) => line !== "")
    .map((line) => ({ ...(JSON.parse(line) as object), timestamp }));
  const calls = (run.calls ?? []).map((named, i) => ({
    type: "message",
    id: `c${String(i)}`,
    timestamp,
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: `t${String(i)}`,
          name: "bash",
          arguments: { command: `cd ${named} && git status` },
        },
      ],
    },
  }));
  const file = join(sessions, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(
    file,
    [header, ...entries, ...calls].map((line) => JSON.stringify(line)).join("\n"),
  );
  return file;
}

/** The orchestrator's session folder in the main checkout, and one of its session subfolders. */
const MAIN_FOLDER = "-aletha";
const PARENT = `${MAIN_FOLDER}/2026-12-08T09-00-00-000Z_s-orchestrator`;

function record(root: string, home: string) {
  return recordSessions({ cwd: root, home, env: ENV, now: NOW, allowNone: true });
}

const sessionsOf = (text: string) =>
  parseUsageFile(text).map(({ harness, session }) => `${harness}:${session}`);

describe("aletha usage record with omp subagent sessions", () => {
  it(
    "counts a subagent session that ran from the main checkout and worked in this work tree",
    SLOW,
    () => {
      const { home, main, root } = layout();
      ompSession(home, `${PARENT}/Work7.jsonl`, "s-work7", {
        cwd: main,
        // A call longer than the chunks the file is read in comes first.
        calls: [`/tmp/${"x".repeat(200_000)}`, main, `${root}/packages`],
      });

      const output = record(root, home);
      expect(output).toMatchObject({ exitCode: 0, stderr: "" });
      expect(output.stdout).toContain("usage record: 1 session since ");

      // ship's evidence commit, then the merge in the main checkout.
      git(root, "add", "-A", "--", ".aletha/evidence/7");
      git(root, "commit", "-q", "-m", "chore(evidence): #7");
      git(main, "merge", "-q", "--no-ff", "-m", "merge", "bot/7-probe");
      expect(parseUsageFile(git(main, "show", `main:${BUNDLE_USAGE}`))).toEqual([
        {
          schema: 1,
          session: "s-work7",
          harness: "omp",
          at: NOW.toISOString(),
          models: sessionUsage("omp", OMP),
        },
      ]);
    },
  );

  it("counts a subagent session that ran in this work tree at any depth", SLOW, () => {
    const { home, main, root } = layout();
    const folder = "-aletha-worktrees-7/2026-12-08T09-00-00-000Z_s-author";
    ompSession(home, `${folder}/Review.jsonl`, "s-review", { cwd: root });
    // Reading the main checkout's files is no work there.
    ompSession(home, `${folder}/Review/Review.Probe.jsonl`, "s-probe", {
      cwd: root,
      calls: [`${main}/AGENTS.md`],
    });

    expect(record(root, home)).toMatchObject({ exitCode: 0, stderr: "" });
    expect(sessionsOf(readFileSync(join(root, BUNDLE_USAGE), "utf8")).sort()).toEqual([
      "omp:s-probe",
      "omp:s-review",
    ]);
  });

  it("leaves out subagents of other work trees and the orchestrator", SLOW, () => {
    const { home, main, root, other } = layout();
    const repo = temp("aletha-other-repo-");
    const sub = (name: string, run: Run) =>
      ompSession(home, `${PARENT}/${name}.jsonl`, `s-${name}`, run);
    sub("other-first", { cwd: main, calls: [`${other}/src`, root] });
    sub("in-tmp", { cwd: main, calls: ["/tmp/scratch"] });
    sub("prefix", { cwd: main, calls: [`${root}0/src`, `${root}-old`] });
    sub("other-repo", { cwd: repo, calls: [root] });
    sub("before", { cwd: main, start: LONG_AGO, calls: [root] });
    ompSession(home, `${PARENT}.jsonl`, "s-orchestrator", { cwd: main, calls: [root] });
    // Ran in this work tree, but the first work tree it named is ticket 74's.
    const here = "-aletha-worktrees-7/s-7/Moved.jsonl";
    ompSession(home, here, "s-moved", { cwd: root, calls: [`${other}/src`, `${root}/src`] });
    // The control: a subagent of ticket 74's worktree whose first named work tree is this one.
    ompSession(home, "-aletha-worktrees-74/s-74/Helper.jsonl", "s-control", {
      cwd: other,
      calls: ["/tmp/scratch", `${main}/AGENTS.md`, `${root}/src`],
    });

    expect(record(root, home)).toMatchObject({ exitCode: 0, stderr: "" });
    expect(sessionsOf(readFileSync(join(root, BUNDLE_USAGE), "utf8"))).toEqual(["omp:s-control"]);
    // Each counts for the work tree it named first, and for that one only.
    expect(record(other, home)).toMatchObject({ exitCode: 0, stderr: "" });
    const there = readFileSync(join(other, ".aletha/evidence/74/usage.jsonl"), "utf8");
    expect(sessionsOf(there).sort()).toEqual(["omp:s-moved", "omp:s-other-first"]);
  });
});
