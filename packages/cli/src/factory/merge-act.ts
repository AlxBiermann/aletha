// What `aletha factory merge` does with one judged pull request, and the state each failure leaves
// behind (docs/architecture/factory.md, "When a call fails").
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import {
  DEMOTION_LABEL,
  FACTORY_WORKFLOWS,
  automation,
  isDemotionNotice,
  isRevertCommit,
  unrequiredChecks,
} from "@aletha/core";
import type { AuditEntry, MergeReason, OpenPull } from "@aletha/core";
import { acting, disarmAll, failed, tryRecord } from "./act.ts";
import type { Actor, Armed } from "./act.ts";
import { readAudit } from "./audit.ts";
import type { RemoteOptions } from "./audit.ts";
import { findIssue } from "./issue.ts";
import { ownArming } from "./merge-input.ts";
import type { JudgedPull, Rules } from "./merge-input.ts";
import { READY, arm, dispatchWorkflow, landedCommit, mergePull } from "./remote.ts";

export interface MergeOptions extends RemoteOptions {
  readonly pr?: number | undefined;
  readonly github: string;
  readonly dryRun?: true | undefined;
  readonly workflowToken?: true | undefined;
}

/** One run: who acts, by which rules, and what it has to report at its end. */
export interface MergeRun {
  readonly actor: Actor;
  rules: Rules;
  readonly options: MergeOptions;
  /** The commit the default branch must be at: the checkout, then this run's own last merge. */
  tip: string;
  /** Why this run merges and arms nothing more; null while it may. */
  halt: string | null;
  /** What this run armed. */
  readonly armed: Armed[];
  /** What was not done although it should have been; exit 1. */
  readonly problems: string[];
  /** Those of them that only a person can settle; they go into the issue. */
  readonly open: string[];
}

const name = ({ number }: Pick<OpenPull, "number">) => `#${String(number)}`;
const texts = (reasons: readonly MergeReason[]) => reasons.map(({ text }) => text).join("; ");
const codes = (reasons: readonly MergeReason[]) =>
  [...new Set(reasons.map(({ code }) => code))].join(", ");

/** Notes what a person has to settle. */
function leaveOpen(run: MergeRun, problem: string): void {
  run.problems.push(problem);
  run.open.push(problem);
}

/** The open issue of the watch, null for none; not known is as good as open. */
export async function readDemotionIssue({ target }: Actor): Promise<Rules["demotionIssue"]> {
  try {
    return (await findIssue(target, DEMOTION_LABEL, isDemotionNotice))?.number ?? null;
  } catch (error) {
    failed(error);
    return "unread";
  }
}

/** Disarms `pull`; the words for its line. What stays armed or unrecorded is a person's. */
export async function switchOff(run: MergeRun, pull: Armed, why: string): Promise<string> {
  const [end] = await disarmAll(run.actor, [pull], why);
  if (end === undefined) throw new Error("factory merge: nothing was disarmed");
  if (end.armed !== null) {
    leaveOpen(run, `${name(pull)} may still be armed although it must not merge: ${end.armed}`);
    return "not disarmed";
  }
  if (end.unrecorded !== null) {
    leaveOpen(run, `${name(pull)} was disarmed, but the audit log lacks it: ${end.unrecorded}`);
  }
  return "disarmed";
}

/**
 * This automation's arming of `pull`, null when it is a person's. A log that cannot be read answers
 * `unread`, which counts as its own: a person can arm again, a merge cannot be taken back.
 */
export async function armingOf(
  { actor }: MergeRun,
  pull: Pick<OpenPull, "number">,
): Promise<AuditEntry | "unread" | null> {
  try {
    const log = await readAudit(actor.target, actor.context.now().toISOString());
    return ownArming(log, pull.number);
  } catch (error) {
    failed(error);
    return "unread";
  }
}

/** Whether this command starts the post-merge run: it is on, and the token's merges start none. */
function startsPostMerge({ actor, rules, options }: MergeRun): boolean {
  if (options.workflowToken !== true) return false;
  if (automation(rules.automations, "revert").state !== "on") return false;
  return existsSync(resolve(actor.context.cwd, FACTORY_WORKFLOWS.revert.path));
}

/** Starts the post-merge run; without it nobody watches what `pull` did to the main line. */
async function startPostMerge(run: MergeRun, { pull, branch }: JudgedPull): Promise<void> {
  if (!startsPostMerge(run)) return;
  try {
    await dispatchWorkflow(run.actor.target, FACTORY_WORKFLOWS.revert.path, branch);
  } catch (error) {
    const why = failed(error);
    leaveOpen(
      run,
      `the post-merge run after ${name(pull)} did not start; start it by hand: ${why}`,
    );
  }
}

/**
 * Whether the run may go on from its merge `commit`. It landed on what GitHub's tip was at that moment:
 * another commit than the judged one can hold other rules. A revert changes the level.
 */
async function goOn(run: MergeRun, commit: string): Promise<void> {
  try {
    const { parent, ...message } = await landedCommit(run.actor.target, commit);
    const author = { sha: commit, date: "" };
    if (parent !== run.tip) run.halt = "the default branch moved; the next run judges it";
    else if (isRevertCommit({ ...author, ...message })) {
      run.halt = "a revert was merged; the next run judges the level again";
    }
    run.tip = commit;
  } catch (error) {
    run.halt = `what the last merge landed on was not read: ${failed(error)}`;
  }
}

async function mergeNow(run: MergeRun, judged: JudgedPull): Promise<string> {
  const { pull, decision } = judged;
  const act = { action: "merge" as const, subject: name(pull), head: pull.head };
  const { method } = run.rules.policy.autoMerge;
  const ended = await acting(run.actor, act, texts(decision.reasons), async () => {
    const value = await mergePull(run.actor.target, pull, { method });
    // Before the outcome's line: a log that fails now must not leave the merge unwatched.
    await startPostMerge(run, judged);
    return { value, done: `merged as ${value}` };
  });
  if ("refused" in ended) return `wait ${name(pull)}: ${ended.refused}`;
  if ("unknown" in ended) {
    run.halt = `whether ${name(pull)} was merged is not known`;
    await startPostMerge(run, judged);
    leaveOpen(run, `${name(pull)} may have been merged: ${ended.unknown}`);
    return `wait ${name(pull)}: it may have been merged: ${ended.unknown}`;
  }
  if (ended.unrecorded !== null) {
    leaveOpen(run, `${name(pull)} was merged, but the audit log lacks it: ${ended.unrecorded}`);
    run.halt = "the audit log could not be written";
  } else await goOn(run, ended.value);
  return `merge ${name(pull)}: ${ended.value}`;
}

async function armNow(run: MergeRun, { pull, decision }: JudgedPull): Promise<string> {
  const { actor, rules } = run;
  const act = { action: "arm" as const, subject: name(pull), head: pull.head };
  const ended = await acting(actor, act, texts(decision.reasons), async () => {
    await arm(actor.target, pull, rules.policy.autoMerge.method);
    return { value: true, done: "GitHub merges it once its rules are met" };
  });
  if ("refused" in ended) return `wait ${name(pull)}: ${ended.refused}`;
  if ("unknown" in ended) {
    const off = await switchOff(run, pull, "whether it was armed was not known");
    return `wait ${name(pull)}: it may have been armed: ${ended.unknown}; ${off}`;
  }
  if (ended.unrecorded !== null) {
    const off = await switchOff(run, pull, "its arming could not be recorded");
    return `wait ${name(pull)}: its arming could not be recorded; ${off}`;
  }
  run.armed.push(pull);
  return `merge ${name(pull)}: armed, GitHub merges it once its rules are met`;
}

/**
 * An armed pull request the decision allows. A head pushed since the arming, and an arming of an earlier
 * month, get a line of their own: the log is read back one month only.
 */
async function stayArmed(run: MergeRun, { pull }: JudgedPull): Promise<string> {
  const { actor } = run;
  const own = await armingOf(run, pull);
  if (own === null) return `merge ${name(pull)}: is armed already, by a person`;
  if (own === "unread") {
    const off = await switchOff(run, pull, "the audit log could not be read");
    return `wait ${name(pull)}: the audit log could not be read; ${off}`;
  }
  const missing = unrequiredChecks(pull);
  if (missing.length > 0) {
    const off = await switchOff(run, pull, "the default branch does not require the gate's checks");
    return `wait ${name(pull)}: ${notRequired(missing)}; ${off}`;
  }
  run.armed.push(pull);
  const month = actor.context.now().toISOString().slice(0, 7);
  if (own.head !== pull.head || own.at.slice(0, 7) !== month) {
    const act = { action: "arm" as const, subject: name(pull), head: pull.head };
    const problem = await tryRecord(actor, act, "done", "still armed, judged again at this head");
    if (problem !== null) run.problems.push(`${name(pull)}: ${problem}`);
  }
  return `merge ${name(pull)}: is armed already`;
}

const notRequired = (missing: readonly string[]) =>
  `the default branch does not require ${missing.join(", ")}, so GitHub would merge a later push unjudged`;

/** What the run does with an allowed pull request; else why it waits. */
function step(
  run: MergeRun,
  { pull }: JudgedPull,
): "stay" | "merge" | "arm" | { readonly wait: string } {
  if (pull.armed) return "stay";
  if (run.halt !== null) return { wait: run.halt };
  if (READY.has(pull.mergeState)) return "merge";
  const wait = `GitHub does not merge it now (${pull.mergeState.toLowerCase()})`;
  const waits = pull.mergeState === "BLOCKED" || pull.mergeState === "BEHIND";
  // GitHub makes the merge of an armed one, with this token, and nobody would start its post-merge run.
  const arms = run.rules.policy.autoMerge.mode === "native" && !startsPostMerge(run);
  if (!arms || !waits) return { wait };
  const missing = unrequiredChecks(pull);
  return missing.length === 0 ? "arm" : { wait: `${wait}; not armed: ${notRequired(missing)}` };
}

/** Whether the watch switched auto-merge off since this run began; the run then ends its acting. */
async function switchedOffMeanwhile(run: MergeRun): Promise<boolean> {
  const demotionIssue = await readDemotionIssue(run.actor);
  if (demotionIssue === null) return false;
  run.rules = { ...run.rules, demotionIssue };
  run.halt = "the watch switched auto-merge off";
  return true;
}

/** Merges or arms what the decision allows, or says what it waits for. */
export async function allowed(run: MergeRun, judged: JudgedPull): Promise<string> {
  const { pull, tip } = judged;
  if (tip !== run.tip)
    run.halt ??= "the default branch moved since the checkout; the next run judges it";
  const next = step(run, judged);
  if (typeof next === "object") return `wait ${name(pull)}: ${next.wait}`;
  if (run.options.dryRun === true) return `merge ${name(pull)}: dry run, would ${next}`;
  if (next === "stay") return stayArmed(run, judged);
  if (await switchedOffMeanwhile(run)) return `wait ${name(pull)}: ${String(run.halt)}`;
  return next === "merge" ? mergeNow(run, judged) : armNow(run, judged);
}

/** Says why not, and switches off the auto-merge when this automation armed it. */
export async function refused(
  run: MergeRun,
  pull: Armed & { readonly armed: boolean },
  reasons: readonly MergeReason[] | string,
): Promise<string> {
  const [why, code] =
    typeof reasons === "string" ? [reasons, "it was not read"] : [texts(reasons), codes(reasons)];
  const line = `wait ${name(pull)}: ${why}`;
  if (!pull.armed || (await armingOf(run, pull)) === null) return line;
  if (run.options.dryRun === true) return `${line}; dry run, would disarm it`;
  return `${line}; ${await switchOff(run, pull, `no longer qualifies: ${code}`)}`;
}
