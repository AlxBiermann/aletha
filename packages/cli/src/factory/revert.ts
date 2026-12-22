// `aletha factory revert`: reverts the one change that turned the main line red, through an ordinary
// pull request, and hands it back to its author (F-2; docs/architecture/factory.md, "The revert
// command"). Everything doubtful goes to a person in one issue.
import {
  LOOK_BACK,
  MAIN_RED_LABEL,
  REVERT_MINUTES,
  automation,
  handBackComment,
  isMainRedNotice,
  mainLineStatus,
  mainRedNotice,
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
import type {
  AuditEntry,
  MainChange,
  Policy,
  PullState,
  RedResult,
  RevertDecision,
} from "@aletha/core";
import { TransientFailure } from "../github/index.ts";
import { acting, actorOf, entryOf, failed, isRefusal, tryRecord } from "./act.ts";
import type { Actor } from "./act.ts";
import { recordAudit } from "./audit.ts";
import type { AuditTarget, RemoteOptions } from "./audit.ts";
import { readAutomations, readFactoryPolicy } from "./config.ts";
import type { FactoryContext } from "./config.ts";
import { commentOnce, findIssue, notify } from "./issue.ts";
import { logUrl, readMeasured } from "./revert-input.ts";
import type { Measured } from "./revert-input.ts";
import { READY, logLine, mergePull, readPull } from "./remote.ts";
import { commitRevert, landedChanges, pushRevert, withBench } from "./revert-git.ts";
import type { Bench, Landed } from "./revert-git.ts";

export interface RevertOptions extends RemoteOptions {
  readonly commit: string;
  readonly results: string;
  readonly dryRun?: true | undefined;
  readonly workflowToken?: true | undefined;
}

/** Between two looks at the revert's checks. */
const CHECK_WAIT_MS = 10_000;

/** Who acts and what was measured: enough to tell a person, whatever failed. */
interface Case {
  readonly actor: Actor;
  readonly options: RevertOptions;
  readonly measured: Measured;
  readonly red: RedResult;
  /** How far the revert got: what the issue names when a call fails. */
  readonly progress: { change: MainChange | null; pull: number | null; reverted: boolean };
}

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

type HandOver = Pick<Parameters<typeof mainRedNotice>[0], "reasons" | "candidates" | "pull">;

/** Tells a person in the one issue; always exit 1. Throws only when GitHub does not take the issue. */
async function handOver({ actor, options, red }: Case, how: HandOver): Promise<number> {
  const { context } = actor;
  for (const reason of how.reasons) context.error(logLine(`a person decides: ${reason}`));
  if (options.dryRun === true) return 1;
  const notice = { ...mainRedNotice({ red, ...how }), label: MAIN_RED_LABEL };
  const told = await notify(actor, { ...notice, isOwn: isMainRedNotice, commit: options.commit });
  context.error(`issue ${MAIN_RED_LABEL}: #${String(told.number)}`);
  if (told.unrecorded !== null) context.error(logLine(`factory revert: ${told.unrecorded}`));
  return 1;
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

/** Closes the claim as failed and hands over. */
async function stopped(run: Case, change: MainChange, reason: string): Promise<number> {
  const act = { action: "revert" as const, subject: change.commit, head: change.commit };
  const problem = await tryRecord(run.actor, act, "failed", reason);
  if (problem !== null) run.actor.context.error(logLine(`factory revert: ${problem}`));
  return handOver(run, { reasons: [reason], candidates: [change], pull: run.progress.pull });
}

/**
 * A change an earlier run took up. That run told a person, unless it was cut off: an open issue stays as
 * it is, because it can name the open revert; without one there is one now.
 */
async function takenBefore(run: Run, change: MainChange, when: string): Promise<number> {
  const { context, target } = run.actor;
  const branch = revertBranch(change.commit);
  const reason = `${change.commit} was ${when}; nothing is reverted twice: look at the pull request from ${branch} and merge or close it`;
  const open = await findIssue(target, MAIN_RED_LABEL, isMainRedNotice);
  if (open === null) {
    return handOver(run, { reasons: [reason], candidates: [change], pull: null });
  }
  context.error(logLine(`a person decides: ${reason}`));
  context.error(`issue ${MAIN_RED_LABEL}: #${String(open.number)} is open`);
  return 1;
}

/** Minutes since the first red result, one decimal. */
function minutesSince({ measured, actor }: Case): number {
  const since = measured.redSince ?? actor.context.now();
  return Math.round((actor.context.now().getTime() - since.getTime()) / 6000) / 10;
}

/** What no waiting changes, null for nothing. */
function objection(pull: PullState, head: string): string | null {
  if (pull.state !== "OPEN") return `the revert is ${pull.state.toLowerCase()} already`;
  if (pull.head !== head) return "someone pushed to the revert's branch";
  return pull.changesRequested + pull.openThreads > 0 ? "a reviewer objects to the revert" : null;
}

/** What still stands against merging the revert `number` at `head`: null: nothing; `wait`: not yet. */
async function standing(run: Run, number: number, head: string) {
  const { pull } = await readPull(run.actor.target, number);
  const stop = objection(pull, head);
  if (stop !== null) return { stop };
  const required = pull.checks.filter((check) => check.required && check.head === head);
  if (required.some(({ state }) => state === "not green")) {
    return { stop: "a required check of the revert is red" };
  }
  if (!READY.has(pull.mergeState) || pull.unread.length > 0) {
    return { wait: "the revert's required checks or rules were not met" };
  }
  if (required.length === 0) return { wait: "no required check judged the revert" };
  const running = required.some(({ state }) => state === "running");
  return running ? { wait: "a required check of the revert did not end" } : null;
}

/** `standing`, where GitHub giving no answer is one more thing to wait for. */
async function standingNow(run: Run, number: number, head: string) {
  try {
    return await standing(run, number, head);
  } catch (error) {
    if (!(error instanceof TransientFailure)) throw error;
    return { wait: "GitHub did not say how the revert stands" };
  }
}

/** Waits until the revert may merge; why it may not within the ten minutes. */
async function waitForChecks(run: Run, number: number, head: string): Promise<string | null> {
  for (;;) {
    const against = await standingNow(run, number, head);
    if (against === null) return null;
    if ("stop" in against) return against.stop;
    if (minutesSince(run) >= REVERT_MINUTES) {
      return `${against.wait} within ${String(REVERT_MINUTES)} minutes`;
    }
    await run.actor.context.wait(CHECK_WAIT_MS);
  }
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
  if ("value" in opened) return { number: opened.value };
  if ("refused" in opened) {
    actor.context.error(logLine(opened.refused));
    return { stop: "GitHub refused to open the revert's pull request" };
  }
  const number = await openedPull(run, change);
  const stop = `GitHub did not say whether it opened the revert of ${revertBranch(change.commit)}`;
  return number === null ? { stop } : { number };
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

/** Merges the revert at the head whose checks were read; GitHub's no goes to a person. */
async function mergeRevert(run: Run, change: MainChange, pull: Pull): Promise<number> {
  const { actor, policy } = run;
  const { number, head, title } = pull;
  const how = {
    method: policy.autoMerge.method,
    title: `${title} (#${String(number)})`,
    message: revertsLine(change.commit),
  };
  try {
    await mergePull(actor.target, { number, head }, how);
  } catch (error) {
    const reason = isRefusal(error)
      ? `GitHub refused to merge the revert with ${String(error.status)}`
      : `whether the revert was merged is not known: ${failed(error)}`;
    return stopped(run, change, reason);
  }
  run.progress.reverted = true;
  const act = { action: "revert" as const, subject: change.commit, head };
  const took = `${minutesSince(run).toFixed(1)} minutes after the first red result`;
  const unrecorded = await tryRecord(actor, act, "done", `reverted by #${String(number)}, ${took}`);
  actor.context.log(`reverted ${change.commit} by #${String(number)}, ${took}`);
  if (unrecorded !== null) actor.context.error(logLine(`factory revert: ${unrecorded}`));
  await handBack(run, change, number);
  return unrecorded === null ? 0 : 1;
}

/** The revert's pull request. */
interface Pull {
  readonly number: number;
  readonly head: string;
  readonly title: string;
}

async function revertChange(run: Run, change: MainChange, subject: string): Promise<number> {
  const { actor, bench, options } = run;
  const title = revertTitle(subject);
  if (options.dryRun === true) {
    actor.context.log(`dry run: would revert ${change.commit} (#${String(change.pr)})`);
    return 0;
  }
  const before = await claim(run, change);
  if (before !== null) return takenBefore(run, change, before);
  run.progress.change = change;
  const head = commitRevert(bench, change.commit, title);
  if (head === null) return stopped(run, change, "the revert does not apply cleanly");
  const unpushed = pushRevert(bench, change.commit);
  if (unpushed !== null) return stopped(run, change, unpushed);
  const opened = await openPull(run, change, title, head);
  if ("stop" in opened) return stopped(run, change, opened.stop);
  const { number } = opened;
  run.progress.pull = number;
  if (options.workflowToken === true) {
    const reason = "the revert was opened with GITHUB_TOKEN: a person approves its workflows";
    return stopped(run, change, reason);
  }
  const against = await waitForChecks(run, number, head);
  if (against !== null) return stopped(run, change, against);
  return mergeRevert(run, change, { number, head, title });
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
  if (decision.action === "human") return handOver(run, { ...decision, pull: null });
  const { change } = decision;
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
    if (automation(readAutomations(bench.dir), "revert").state !== "on") return null;
    const { policy, sha256 } = readFactoryPolicy(bench.dir);
    return decide({ ...found, actor: { ...actor, policy: sha256 }, policy, branch, bench });
  });
}

/** Ends a run a call broke off: reverted already, green, or a person is told how far it got. */
async function brokenOff(found: Case, error: unknown): Promise<number> {
  const { actor, measured, progress } = found;
  const why = failed(error);
  actor.context.error(logLine(`factory revert: ${why}`));
  if (progress.reverted || measured.verdict === "green") return 1;
  const reason = `the revert could not go on: ${why}`;
  if (progress.change !== null) return stopped(found, progress.change, reason);
  return handOver(found, { reasons: [reason], candidates: [], pull: null });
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
  const progress = { change: null, pull: null, reverted: false };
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
