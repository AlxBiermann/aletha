// `aletha factory revert`: reverts the one change that turned the main line red, through an ordinary
// pull request, and hands it back to its author (F-2; docs/architecture/factory.md, "The revert
// command"). Everything doubtful goes to a person in one issue.
import {
  LOOK_BACK,
  automation,
  handBackComment,
  mainLineStatus,
  openPullNumber,
  parseDefaultBranch,
  parseMainLineState,
  parseNumber,
  revertBranch,
  revertDecision,
  revertPullBody,
  revertTitle,
  revertsLine,
} from "@aletha/core";
import type { AuditEntry, MainChange, Policy, RevertDecision } from "@aletha/core";
import {
  acting,
  actorOf,
  entryOf,
  failed,
  isRefusal,
  requireCommittedRules,
  tryRecord,
} from "./act.ts";
import { recordAudit } from "./audit.ts";
import type { AuditTarget } from "./audit.ts";
import { readAutomations, readFactoryPolicy } from "./config.ts";
import type { FactoryContext } from "./config.ts";
import { commentOnce } from "./issue.ts";
import { logLine, mergePull, readPull } from "./remote.ts";
import { checkoutTip, commitRevert, landedChanges, pushRevert, withBench } from "./revert-git.ts";
import type { Bench, Landed } from "./revert-git.ts";
import { logUrl, readMeasured } from "./revert-input.ts";
import { brokenOff, handOver, stopped, takenBefore } from "./revert-tell.ts";
import type { Case, RevertOptions } from "./revert-tell.ts";
import { isMerged, minutesSince, waitForChecks } from "./revert-wait.ts";
import type { Revert } from "./revert-wait.ts";

export type { RevertOptions } from "./revert-tell.ts";

interface Run extends Case {
  readonly policy: Policy;
  /** The default branch. */
  readonly branch: string;
  readonly bench: Bench;
}

const stateOf = async ({ api, path }: AuditTarget, commit: string) =>
  (await api.get(api.url(`${path}/commits/${commit}/status`), parseMainLineState)).value;

/** `landed` with the recorded results: from the measured commit back to a green one, and after it. */
async function withStates(run: Run, landed: readonly Landed[]): Promise<MainChange[]> {
  const { actor, options, measured } = run;
  const at = landed.findIndex(({ commit }) => commit === options.commit);
  const states = new Map<string, MainChange["state"]>();
  if (measured.verdict === "red" && at >= 0) {
    states.set(options.commit, "red");
    for (const { commit } of landed.slice(at + 1).slice(-LOOK_BACK)) {
      states.set(commit, await stateOf(actor.target, commit));
    }
    for (const { commit } of landed.slice(Math.max(0, at - LOOK_BACK), at).reverse()) {
      const state = await stateOf(actor.target, commit);
      states.set(commit, state);
      if (state === "green") break;
    }
  }
  return landed.map((change) => ({ ...change, state: states.get(change.commit) ?? "unknown" }));
}

/**
 * Takes the change up in the log, once ever: the time an earlier run did, null when this one does now.
 * Checked and written in one step, so two runs never both do.
 */
async function claim({ actor }: Run, change: MainChange): Promise<string | null> {
  const act = { action: "revert" as const, subject: change.commit, head: change.commit };
  const reason = "first red change after a green one, failed twice";
  const intended = entryOf(actor, act, { outcome: "intended", reason });
  const written = await recordAudit(actor.target, intended, (log: readonly AuditEntry[]) => {
    const taken = log.find(
      ({ action, subject }) => action === "revert" && subject === change.commit,
    );
    if (taken === undefined) return intended;
    // `recordAudit` writes what it is given: the second claim is a refusal in the log, no claim.
    return { ...intended, action: "refuse", outcome: "done", reason: `taken up on ${taken.at}` };
  });
  return written.action === "refuse" ? written.reason : null;
}

/** The open pull request from the revert's branch; null for none. */
async function openedPull({ actor }: Run, change: MainChange): Promise<number | null> {
  const { api, path, repo } = actor.target;
  const owner = repo.slice(0, repo.indexOf("/"));
  const query = { head: `${owner}:${revertBranch(change.commit)}`, state: "open" };
  return (await api.get(api.url(`${path}/pulls`, query), openPullNumber)).value;
}

/** Opens the pull request of the pushed branch; its number, or why there is none. */
async function openPull(run: Run, change: MainChange, title: string, head: string) {
  const { actor, options, red, branch } = run;
  const { api, path } = actor.target;
  const act = { action: "open-pr" as const, subject: change.commit, head };
  const opened = await acting(actor, act, "opens the revert", async () => {
    const body = revertPullBody(change, red, options.workflowToken === true);
    const pull = { title, body, head: revertBranch(change.commit), base: branch };
    const number = await api.post(api.url(`${path}/pulls`), pull, parseNumber);
    return { value: number, done: `opened #${String(number)}` };
  });
  if ("value" in opened) return { number: opened.value, unrecorded: opened.unrecorded };
  if ("refused" in opened) {
    actor.context.error(logLine(opened.refused));
    return { stop: "GitHub refused to open the revert's pull request" };
  }
  const number = await openedPull(run, change);
  const stop = `GitHub did not say whether it opened the revert of ${revertBranch(change.commit)}`;
  return number === null ? { stop } : { number, unrecorded: null };
}

/** Tells the author on the change's own pull request, once. */
async function handBack(run: Run, change: MainChange, pull: number): Promise<void> {
  const { actor, red } = run;
  if (change.pr === null) return;
  const { pull: original } = await readPull(actor.target, change.pr);
  const { author, issues } = original;
  const text = handBackComment(change, red, { pull, author, issues });
  await commentOnce(actor.target, change.pr, text);
  actor.context.log(`#${String(change.pr)} went back to its author`);
}

/** Writes down that the revert is on the main line and hands the change back to its author. */
async function settle(run: Run, change: MainChange, { number, head }: Revert): Promise<number> {
  const { actor, progress } = run;
  progress.reverted = true;
  // Settled: the issue asks nobody to merge or close it.
  progress.pull = null;
  progress.branch = null;
  const act = { action: "revert" as const, subject: change.commit, head };
  const took = `${minutesSince(run).toFixed(1)} minutes after the first red result`;
  const unrecorded = await tryRecord(actor, act, "done", `reverted by #${String(number)}, ${took}`);
  actor.context.log(`reverted ${change.commit} by #${String(number)}, ${took}`);
  if (unrecorded !== null) actor.context.error(logLine(`factory revert: ${unrecorded}`));
  await handBack(run, change, number);
  return unrecorded === null ? 0 : 1;
}

/** Merges the revert at the head whose checks were read. */
async function mergeRevert(
  run: Run,
  change: MainChange,
  revert: Revert,
  title: string,
): Promise<number> {
  const { actor, policy } = run;
  const how = {
    method: policy.autoMerge.method,
    title: `${title} (#${String(revert.number)})`,
    message: revertsLine(change.commit),
  };
  try {
    await mergePull(actor.target, revert, how);
  } catch (error) {
    if (!isRefusal(error)) {
      // No outcome in the log: it may be merged.
      const reasons = [`whether the revert was merged is not known: ${failed(error)}`];
      return handOver(run, { reasons, candidates: [change] });
    }
    // GitHub also refuses what somebody merged a moment ago.
    if (!(await isMerged(run, revert))) {
      const reason = `GitHub refused to merge the revert with ${String(error.status)}`;
      return stopped(run, change, reason);
    }
  }
  return settle(run, change, revert);
}

/** Whether `revert` is still on at the default branch's tip as it is now: the kill switch. */
function stillOn({ bench, branch }: Run): boolean {
  checkoutTip(bench, branch);
  requireCommittedRules({ cwd: bench.dir, env: bench.env });
  return automation(readAutomations(bench.dir), "revert").state === "on";
}

/** Waits for the checks of the open revert and merges it, unless somebody did or nobody may. */
async function bringIn(
  run: Run,
  change: MainChange,
  revert: Revert,
  title: string,
): Promise<number> {
  const now = await waitForChecks(run, revert);
  if ("stop" in now) return stopped(run, change, now.stop);
  if ("merged" in now) return settle(run, change, revert);
  if (!stillOn(run)) {
    return stopped(run, change, "revert was switched off while the checks of the revert ran");
  }
  return mergeRevert(run, change, revert, title);
}

async function revertChange(run: Run, change: MainChange, subject: string): Promise<number> {
  const { actor, bench, branch, options, progress } = run;
  const title = revertTitle(subject);
  if (options.dryRun === true) {
    actor.context.log(`dry run: would revert ${change.commit} (#${String(change.pr)})`);
    return 0;
  }
  const before = await claim(run, change);
  if (before !== null) return takenBefore(run, change, before);
  progress.change = change;
  const head = commitRevert(bench, change.commit, title);
  if (head === null) return stopped(run, change, "the revert does not apply cleanly");
  const unpushed = pushRevert(bench, change.commit);
  if (unpushed !== null) return stopped(run, change, unpushed);
  progress.branch = revertBranch(change.commit);
  const opened = await openPull(run, change, title, head);
  if ("stop" in opened) return stopped(run, change, opened.stop);
  progress.pull = opened.number;
  if (options.workflowToken === true) {
    const reason = "the revert was opened with GITHUB_TOKEN: a person approves its workflows";
    return stopped(run, change, reason);
  }
  const code = await bringIn(run, change, { number: opened.number, head, base: branch }, title);
  if (opened.unrecorded === null) return code;
  actor.context.error(
    logLine(`factory revert: the audit log lacks the opening: ${opened.unrecorded}`),
  );
  return 1;
}

/** Records the measured result on the commit: the next run looks for the last green one. */
async function recordState({ actor, options, measured, red }: Run): Promise<void> {
  if (options.dryRun === true) return;
  const { api, path } = actor.target;
  const url = red.logUrl === null ? {} : { target_url: red.logUrl };
  const body = { ...mainLineStatus(measured.verdict), ...url };
  await api.post(api.url(`${path}/statuses/${options.commit}`), body, () => true);
}

async function decide(run: Run): Promise<number> {
  const { actor, policy, options, measured, bench } = run;
  const { context } = actor;
  await recordState(run);
  const landed = landedChanges(bench);
  const decision: RevertDecision = revertDecision({
    commit: options.commit,
    verdict: measured.verdict,
    changes: await withStates(run, landed),
    policy,
    now: context.now(),
  });
  if (decision.action === "none") {
    context.log(`nothing to revert: ${decision.why}`);
    return 0;
  }
  if (decision.action === "human") return handOver(run, decision);
  const { change } = decision;
  if (change.pr !== null) {
    const { pull } = await readPull(actor.target, change.pr);
    if (pull.mergeCommit !== change.commit) {
      const reasons = [`its subject names #${String(change.pr)}, which was not merged as it`];
      return handOver(run, { reasons, candidates: [change] });
    }
  }
  const subject = landed.find(({ commit }) => commit === change.commit)?.subject ?? change.commit;
  return revertChange(run, change, subject);
}

/** Reads the rules from the default branch's own tip, then decides; `null` when `revert` is off there. */
async function byMergedRules(found: Case, branch: string): Promise<number | null> {
  const { actor } = found;
  const { context, target } = actor;
  // `auditTarget` refused already when there is none.
  const token = context.env.GITHUB_TOKEN ?? context.env.GH_TOKEN ?? "";
  return withBench(context, { repo: target.repo, branch, token }, async (bench) => {
    requireCommittedRules({ cwd: bench.dir, env: bench.env });
    if (automation(readAutomations(bench.dir), "revert").state !== "on") return null;
    const { policy, sha256 } = readFactoryPolicy(bench.dir);
    return decide({ ...found, actor: { ...actor, policy: sha256 }, policy, branch, bench });
  });
}

/** Exit 0: the main line is green, or is again by the revert; 1: a person has to look. */
export async function runRevert(options: RevertOptions, context: FactoryContext): Promise<number> {
  const measured = readMeasured(options, context);
  const { actor } = actorOf("revert", options, context);
  const { state } = automation(readAutomations(context.cwd), "revert");
  if (state !== "on") {
    context.log(`revert is ${state}: nothing was done`);
    return 0;
  }
  const { api, path, repo } = actor.target;
  const red = { commit: options.commit, failed: measured.failed, logUrl: logUrl(repo, context) };
  const progress = { change: null, branch: null, pull: null, reverted: false };
  const found: Case = { actor, options, measured, red, progress };
  try {
    const { value: branch } = await api.get(api.url(path), parseDefaultBranch);
    const code = await byMergedRules(found, branch);
    if (code === null) context.log("revert is not on at the default branch: nothing was done");
    return code ?? 0;
  } catch (error) {
    return brokenOff(found, error);
  }
}
