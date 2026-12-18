// `aletha task done`: verify the checked-out task, never publish or merge it.
import { dirname } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  DEFAULT_BASE,
  TaskError,
  issueFromBranch,
  missingTaskProofs,
  normaliseTaskCriteria,
  taskCompletions,
} from "@aletha/core";
import type { EvidenceRun, FrozenCriteria } from "@aletha/core";
import {
  EvidenceFailure,
  commitRewritten,
  locked,
  mergeBase,
  readBundle,
  rerunOne,
} from "../evidence/index.ts";
import type { TicketRepo, WrittenRun } from "../evidence/index.ts";
import { GateRefusal, runGate } from "../gate/index.ts";
import { find } from "./commands.ts";
import { criteriaFile, gitOk, readFrozen, requireClean, sha256 } from "./start.ts";
import { TaskFailure, localTracker, readTasks, replaceFile, writeRecord } from "./store.ts";
import type { Task, Tracker } from "./store.ts";
import { proofSnapshot } from "./proofs.ts";

interface Checkout extends TicketRepo {
  readonly branch: string;
  readonly head: string;
}

/** The actual local branch, never a PR branch supplied by the environment. */
function checkout({ top, root, policy, dir }: Tracker): { repo: Checkout; task: Task } {
  const branch = gitOk(top, ["branch", "--show-current"]).trim();
  const issue = issueFromBranch(branch, policy.branchPrefix);
  if (issue === null) {
    throw new TaskFailure(["task: not on a task branch; run aletha task start <N>"]);
  }
  const task = readTasks(dir).find((entry) => entry.record.id === issue);
  const status = task?.record.status;
  if (!task || (status !== "In progress" && status !== "Done") || task.record.branch !== branch) {
    throw new TaskFailure([
      `task: #${String(issue)} (${status ?? "no such task"}) was not started on ${branch}; run aletha task start ${String(issue)}`,
    ]);
  }
  requireClean(top, root);
  const head = gitOk(top, ["rev-parse", "HEAD"]);
  const base = policy.base ?? DEFAULT_BASE;
  const shownIn = root === top ? undefined : root;
  return {
    task,
    repo: {
      root: top,
      state: root,
      shownIn,
      issue,
      branch,
      head,
      base,
      inTreeTracker: root === top,
    },
  };
}

/** Record an explained edit before requiring coverage of the new criteria. */
function checkCriteria(repo: Checkout, task: Task, reason: string | undefined): FrozenCriteria {
  const { state, issue } = repo;
  const frozen = readFrozen(state, issue);
  const file = criteriaFile(state, issue);
  if (!frozen)
    throw new TaskFailure([`task: missing ${file}; run aletha task start ${String(issue)}`]);
  const criteria = normaliseTaskCriteria(task.body);
  if (!criteria) throw new TaskFailure([`task: ${task.file} has no proof criteria`]);
  const hash = sha256(criteria);
  if (hash === frozen.hash) return frozen;
  if (!reason?.trim()) {
    throw new TaskFailure([
      `task: proof criteria changed (frozen ${frozen.hash}, live ${hash}); run aletha task done --criteria-changed "<what and why>"`,
    ]);
  }
  // Refuse malformed criteria before replacing the last good record.
  missingTaskProofs(task.body, []);
  const at = new Date().toISOString().slice(0, 10);
  const changes = [...frozen.changes, { at, hash, reason }];
  const originalHash = frozen.changes.length === 0 ? frozen.hash : frozen.originalHash;
  const record = { ...frozen, criteria, hash, changes, originalHash, verified: undefined };
  replaceFile(dirname(file), "criteria.json", `${JSON.stringify(record, null, 2)}\n`);
  return record;
}

/** A clean status alone misses a proof that committed or switched branches. */
function unchanged(repo: Checkout, label: string): void {
  requireClean(repo.root, repo.state, label);
  if (
    gitOk(repo.root, ["rev-parse", "HEAD"]) !== repo.head ||
    gitOk(repo.root, ["branch", "--show-current"]).trim() !== repo.branch
  ) {
    throw new TaskFailure([`task: ${label} changed HEAD or the task branch`]);
  }
}

/** Read only inside the bundle lock, including the final check against concurrent captures. */
function stored(repo: Checkout): readonly EvidenceRun[] {
  return readBundle(repo.state, repo.issue, repo.shownIn)?.runs ?? [];
}

/** Use rerun's verdict and rewrite rules, checking the work tree between commands. */
function rerun(repo: Checkout, task: Task): EvidenceRun[] {
  const runs = locked(repo, () => stored(repo));
  const missing = missingTaskProofs(task.body, runs);
  if (missing.length > 0) {
    throw new TaskFailure(
      missing.map(
        (id) => `task: missing ${id}; run aletha evidence run ${id} "<claim>" -- <command>`,
      ),
    );
  }
  mergeBase(repo.root, repo.base);
  const written: WrittenRun[] = [];
  const failed: string[] = [];
  const verified = runs.map((run) => {
    const result = rerunOne(repo, run, false);
    unchanged(repo, run.id);
    if (!result.passed) failed.push(run.id);
    if (result.rewritten) written.push({ run: result.run, output: result.output, replaces: run });
    return result.run;
  });
  if (written.length > 0) commitRewritten(repo, written);
  if (failed.length > 0) throw new TaskFailure([`task: proof re-run failed: ${failed.join(", ")}`]);
  return verified;
}

/** Re-read the shared store after verification so new siblings and field edits count. */
function finish(dir: string, task: Task): void {
  const tasks = readTasks(dir);
  const current = find(tasks, task.record.id);
  const { record } = current;
  if (
    current.body !== task.body ||
    record.status !== task.record.status ||
    record.branch !== task.record.branch
  ) {
    throw new TaskFailure([
      "task: the task changed during verification; run aletha task done again",
    ]);
  }
  for (const completed of taskCompletions(record, tasks)) writeRecord(dir, completed);
}

export async function runDone(reason: string | undefined): Promise<number> {
  try {
    const tracker = localTracker(process.cwd());
    const { repo, task } = checkout(tracker);
    const frozen = checkCriteria(repo, task, reason);
    const verified = rerun(repo, task);
    const hash = locked(repo, () => proofSnapshot(repo.state, frozen, verified).hash);
    // A local completion judges the checked-out task, even in a job carrying a different PR ref.
    const env = { ...process.env, GITHUB_HEAD_REF: undefined };
    const gate = await runGate(undefined, { cwd: repo.root, env });
    if (!gate.green) {
      console.log(gate.report);
      return 1;
    }
    unchanged(repo, "gate");
    locked(repo, () => {
      const runs = stored(repo);
      if (
        !isDeepStrictEqual(runs, verified) ||
        readFrozen(repo.state, repo.issue)?.hash !== frozen.hash ||
        proofSnapshot(repo.state, frozen, runs).hash !== hash
      ) {
        throw new TaskFailure([
          "task: evidence changed during verification; run aletha task done again",
        ]);
      }
      finish(tracker.dir, task);
      const file = criteriaFile(repo.state, repo.issue);
      const at = new Date().toISOString().slice(0, 10);
      const record = { ...frozen, verified: { at, hash } };
      replaceFile(dirname(file), "criteria.json", `${JSON.stringify(record, null, 2)}\n`);
    });
    console.log(
      `verified: #${String(repo.issue)} on ${repo.branch}: ${String(verified.length)} proof(s), gate green`,
    );
    console.log("next: the branch is local and unmerged; push it the way your team does");
    console.log("optional: aletha task pr publishes the branch and proof output on GitHub");
    return 0;
  } catch (error) {
    if (error instanceof TaskFailure || error instanceof GateRefusal) console.error(error.message);
    else if (error instanceof TaskError || error instanceof EvidenceFailure)
      console.error(`task: ${error.message}`);
    else throw error;
    return 1;
  }
}
