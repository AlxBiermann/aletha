// `aletha task next` and `aletha task start <N>`: which task to work on, and how the work on one
// begins: its branch from the policy's `base` and its proof criteria frozen under the state root
// (docs/architecture/local-mode.md, "Tasks"). Nothing is fetched: local mode never talks to a remote.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_BASE,
  EVIDENCE_ROOT,
  TASKS_DIR,
  TaskError,
  blockedMarkerPath,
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

export const sha256 = (text: string): string =>
  createHash("sha256").update(text, "utf8").digest("hex");

/** Runs git in `cwd`; its exit status, its stdout as written and its stderr. */
function git(cwd: string, args: readonly string[]): { ok: boolean; out: string; err: string } {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.error) throw new TaskFailure([`task: cannot run git: ${result.error.message}`]);
  return { ok: result.status === 0, out: result.stdout, err: result.stderr.trim() };
}

/** Runs git in `cwd` and returns its stdout; refused with git's message when it fails. */
export function gitOk(cwd: string, args: readonly string[]): string {
  const { ok, out, err } = git(cwd, args);
  if (!ok) throw new TaskFailure([`task: \`git ${args.join(" ")}\` failed: ${err}`]);
  return out;
}

/** `aletha task next`: the one decision and the tasks that wait for the human. */
export function runNext(): number {
  return refusing(() => {
    const { dir, policy } = localTracker(process.cwd());
    for (const line of nextTask(readTasks(dir), policy.wip.maxInProgress)) console.log(line);
  });
}

/** Only a tracker kept in the work tree excludes its own task and proof files. */
export function requireClean(top: string, root: string, step?: string): void {
  const own = root === top ? [".", `:(exclude)${TASKS_DIR}`, `:(exclude)${EVIDENCE_ROOT}`] : [];
  const changed = gitOk(top, [
    "--no-optional-locks",
    "status",
    "--porcelain",
    "--untracked-files=normal",
    "--ignore-submodules=none",
    "--",
    ...own,
  ]);
  if (changed === "") return;
  // `XY <path>`: two status letters (either may be a space) and a space before the path.
  const files = changed
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => line.slice(3));
  if (step !== undefined) {
    throw new TaskFailure([
      `task: ${step} changed the work tree (${files.join(", ")}); inspect the changes`,
    ]);
  }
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
export const criteriaFile = (root: string, id: number): string =>
  join(root, evidenceDir(id), "criteria.json");

/** The frozen criteria of task `id`, null when none are frozen; refused when the file is invalid. */
export function readFrozen(root: string, id: number): FrozenCriteria | null {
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

/** Answering a block puts a started task back in Ready without forgetting its branch. */
const resuming = ({ record }: Task): boolean =>
  record.branch !== null || record.status === "In progress";

/** A first start may reuse a failed start's freeze only if it matches. Resumes keep it as is. */
function planFreeze(root: string, task: Task): () => string {
  const { id } = task.record;
  const file = criteriaFile(root, id);
  const frozen = readFrozen(root, id);
  if (frozen !== null) {
    if (!resuming(task) && normaliseTaskCriteria(task.body) !== frozen.criteria) {
      throw new TaskFailure([
        `task: ${file} holds other criteria than #${String(id)} (frozen ${frozen.frozenAt}, ${frozen.hash.slice(0, 12)}); delete it to freeze the current ones`,
      ]);
    }
    return () => `criteria frozen ${frozen.frozenAt}: ${frozen.hash.slice(0, 12)} (${file})`;
  }
  const criteria = normaliseTaskCriteria(task.body);
  // The lint `startRefusals` runs requires a proof criterion, so the section is never empty.
  if (criteria === null) throw new Error(`task #${String(id)} has no proof criteria to freeze`);
  const record = freezeTaskCriteria(id, criteria, new Date().toISOString().slice(0, 10), sha256);
  return () => {
    mkdirSync(join(root, evidenceDir(id)), { recursive: true });
    writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
    return `criteria frozen now: ${record.hash.slice(0, 12)} (${file})`;
  };
}

/** Check out the recorded branch or create it from `base`; never take over a name collision. */
function checkOut(tracker: Tracker, task: Task): { branch: string; args: string[] } {
  const { top, policy } = tracker;
  const { record, title } = task;
  const branch = record.branch ?? taskBranch(policy.branchPrefix, record.id, title);
  const exists = hasCommit(top, `refs/heads/${branch}`);
  if (exists && resuming(task)) {
    return { branch, args: ["switch", "--quiet", "--", branch] };
  }
  if (exists) {
    throw new TaskFailure([
      `task: the branch ${branch} exists already; delete it (git branch -D ${branch}) or keep its work elsewhere first`,
    ]);
  }
  // `--no-track`: a remote base must not become the branch's upstream in .git/config.
  return { branch, args: ["switch", "--quiet", "--no-track", "-c", branch, requireBase(tracker)] };
}

/**
 * `aletha task start <N>`: refused, with nothing changed, unless the task may start (`startRefusals`),
 * the work tree is clean, and the base or the task's branch is there. Only a first start freezes
 * the live criteria; a resumed task keeps its original freeze even after a human decision.
 */
export function runStart(n: string): number {
  return refusing(() => {
    const tracker = localTracker(process.cwd());
    const tasks = readTasks(tracker.dir);
    const task = find(tasks, taskNumber(n));
    const problems = startRefusals(task, tasks, tracker.policy.wip.maxInProgress);
    if (problems.length > 0) throw new TaskFailure(problems.map((problem) => `task: ${problem}`));
    requireClean(tracker.top, tracker.root);
    const { branch, args } = checkOut(tracker, task);
    const freeze = planFreeze(tracker.root, task);
    // A crash after writing Ready may have left the stop exemption behind.
    rmSync(join(tracker.root, blockedMarkerPath(task.record.id)), { force: true });
    // The criteria first, so a failed switch leaves them to reuse.
    console.log(freeze());
    gitOk(tracker.top, args);
    writeRecord(tracker.dir, { ...task.record, status: "In progress", branch });
    const verb = resuming(task) ? "resumed" : "started";
    console.log(`${verb}: #${String(task.record.id)} on ${branch}`);
  });
}
