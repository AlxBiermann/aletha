// `aletha task next` and `aletha task start <N>`: which task to work on, and how the work on one
// begins: its branch from the policy's `base` and its proof criteria frozen under the state root
// (docs/architecture/local-mode.md, "Tasks"). Nothing is fetched: local mode never talks to a remote.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_BASE,
  TaskError,
  evidenceDir,
  freezeTaskCriteria,
  nextTask,
  normaliseTaskCriteria,
  parseFrozenCriteria,
  startRefusals,
  taskBranch,
} from "@aletha/core";
import type { FrozenCriteria } from "@aletha/core";
import { DEFAULT_POLICY_PATH } from "../policy/index.ts";
import { find, refusing, taskNumber } from "./commands.ts";
import { TaskFailure, localTracker, readTasks, writeRecord } from "./store.ts";
import type { Task, Tracker } from "./store.ts";

const sha256 = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

/** Runs git in `cwd`; its exit status and output. */
function git(cwd: string, args: readonly string[]): { ok: boolean; out: string } {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.error) throw new TaskFailure([`task: cannot run git: ${result.error.message}`]);
  return { ok: result.status === 0, out: `${result.stdout}${result.stderr}`.trim() };
}

/** Runs git in `cwd`; refused with git's message when it fails. */
function gitOk(cwd: string, args: readonly string[]): string {
  const { ok, out } = git(cwd, args);
  if (!ok) throw new TaskFailure([`task: \`git ${args.join(" ")}\` failed: ${out}`]);
  return out;
}

/** `aletha task next`: the one decision and the tasks that wait for the human. */
export function runNext(): number {
  return refusing(() => {
    const { dir, policy } = localTracker(process.cwd());
    for (const line of nextTask(readTasks(dir), policy.wip.maxInProgress)) console.log(line);
  });
}

/** Refused when the work tree at `top` has uncommitted changes or untracked files. */
function requireClean(top: string): void {
  const changed = gitOk(top, ["status", "--porcelain"]);
  if (changed === "") return;
  const files = changed.split("\n").map((line) => line.slice(3));
  throw new TaskFailure([
    `task: the work tree has uncommitted changes (${files.join(", ")}); commit or stash them first`,
  ]);
}

/** Whether `ref` names a commit in the repository at `top`. */
const hasCommit = (top: string, ref: string): boolean =>
  git(top, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).ok;

/** The policy's `base`; refused, naming how to get it, when the repository lacks it. */
function requireBase({ top, root, policy }: Tracker): string {
  const base = policy.base ?? DEFAULT_BASE;
  if (hasCommit(top, base)) return base;
  const remote = /^refs\/remotes\/([^/]+)\/(.+)$/.exec(base);
  const next =
    remote === null
      ? `create it, or name another ref as base in ${join(root, DEFAULT_POLICY_PATH)}`
      : `fetch it yourself (git fetch ${remote[1] ?? ""} ${remote[2] ?? ""}); aletha task never fetches`;
  throw new TaskFailure([`task: the base ${base} cannot be found; ${next}`]);
}

/** The path of task `id`'s `criteria.json` under the state root `root`. */
const criteriaFile = (root: string, id: number): string =>
  join(root, evidenceDir(id), "criteria.json");

/** The frozen criteria of task `id`, null when none are frozen; refused when the file is invalid. */
function readFrozen(root: string, id: number): FrozenCriteria | null {
  const file = criteriaFile(root, id);
  if (!existsSync(file)) return null;
  try {
    return parseFrozenCriteria(JSON.parse(readFileSync(file, "utf8")), id, sha256);
  } catch (error) {
    if (error instanceof TaskError) {
      throw new TaskFailure(error.issues.map((issue) => `task: ${file}: ${issue}`));
    }
    if (error instanceof SyntaxError) throw new TaskFailure([`task: ${file}: ${error.message}`]);
    throw error;
  }
}

/** Writes the frozen criteria of `task` under `root`; the line that says so. */
function freeze(root: string, task: Task): string {
  const { id } = task.record;
  const criteria = normaliseTaskCriteria(task.body);
  // The lint `startRefusals` runs requires a proof criterion, so the section is never empty.
  if (criteria === null) throw new Error(`task #${String(id)} has no proof criteria to freeze`);
  const record = freezeTaskCriteria(id, criteria, new Date().toISOString().slice(0, 10), sha256);
  const file = criteriaFile(root, id);
  mkdirSync(join(root, evidenceDir(id)), { recursive: true });
  writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
  return `criteria frozen now: ${record.hash.slice(0, 12)} (${file})`;
}

/**
 * Checks out the branch of `task` and returns it: a Ready task's new branch is created from the
 * policy's `base` (refused when it exists already); an In progress task's branch is checked out,
 * or created from `base` when it is gone.
 */
function checkOut(tracker: Tracker, task: Task): string {
  const { top, policy } = tracker;
  const { record, title } = task;
  const branch = record.branch ?? taskBranch(policy.branchPrefix, record.id, title);
  const exists = hasCommit(top, `refs/heads/${branch}`);
  if (exists && record.status === "In progress") {
    gitOk(top, ["switch", "--quiet", branch]);
    return branch;
  }
  if (exists) {
    throw new TaskFailure([
      `task: the branch ${branch} exists already; delete it (git branch -D ${branch}) or keep its work elsewhere first`,
    ]);
  }
  // `--no-track`: a remote base must not become the branch's upstream in .git/config.
  gitOk(top, ["switch", "--quiet", "--no-track", "-c", branch, requireBase(tracker)]);
  return branch;
}

/**
 * `aletha task start <N>`: refused, with nothing changed, unless the task may start (`startRefusals`),
 * the work tree is clean, and the base or the task's branch is there. A Ready task gets its branch
 * from `base`, its criteria frozen and the status In progress; an In progress task is resumed on
 * its branch, its frozen criteria left as they are.
 */
export function runStart(n: string): number {
  return refusing(() => {
    const tracker = localTracker(process.cwd());
    const tasks = readTasks(tracker.dir);
    const task = find(tasks, taskNumber(n));
    const problems = startRefusals(task, tasks, tracker.policy.wip.maxInProgress);
    if (problems.length > 0) throw new TaskFailure(problems.map((problem) => `task: ${problem}`));
    requireClean(tracker.top);
    const frozen = readFrozen(tracker.root, task.record.id);
    const resumed = task.record.status === "In progress";
    const branch = checkOut(tracker, task);
    if (frozen === null) console.log(freeze(tracker.root, task));
    else {
      const file = criteriaFile(tracker.root, task.record.id);
      console.log(`criteria frozen ${frozen.frozenAt}: ${frozen.hash.slice(0, 12)} (${file})`);
    }
    writeRecord(tracker.dir, { ...task.record, status: "In progress", branch });
    console.log(`${resumed ? "resumed" : "started"}: #${String(task.record.id)} on ${branch}`);
  });
}
