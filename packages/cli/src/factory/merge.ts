// `aletha factory merge`: merges, or arms GitHub's auto-merge for, what the merge decision allows
// (F-1; docs/architecture/factory.md, "The merge command"). It never approves, never bypasses a rule
// and never tries again what GitHub refused.
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { DEMOTION_LABEL, FACTORY_WORKFLOWS, automation, isDemotionNotice } from "@aletha/core";
import type { MergeReason } from "@aletha/core";
import { acting, actorOf, isRefusal, record } from "./act.ts";
import type { Acted, Actor } from "./act.ts";
import { readAudit } from "./audit.ts";
import type { RemoteOptions } from "./audit.ts";
import { headCommit, readAutomations } from "./config.ts";
import type { FactoryContext } from "./config.ts";
import { findIssue } from "./issue.ts";
import { readLevel } from "./judged-level.ts";
import { judgePull, ownArming } from "./merge-input.ts";
import type { JudgedPull, Rules } from "./merge-input.ts";
import { READY, arm, disarm, dispatchWorkflow, logLine, mergePull, openPulls } from "./remote.ts";

export interface MergeOptions extends RemoteOptions {
  readonly pr?: number | undefined;
  readonly github: string;
  readonly dryRun?: true | undefined;
  readonly workflowToken?: true | undefined;
}

/** One run: who acts, by which rules, and the commit the default branch must be at. */
interface Run {
  readonly actor: Actor;
  readonly rules: Rules;
  readonly options: MergeOptions;
  /** The checkout, then the merge commit of this run's own last merge. */
  tip: string;
  /** A merge whose post-merge run did not start. */
  unwatched: boolean;
}

const texts = (reasons: readonly MergeReason[]) => reasons.map(({ text }) => text).join("; ");
const codes = (reasons: readonly MergeReason[]) =>
  [...new Set(reasons.map(({ code }) => code))].join(", ");

/**
 * Whether this command has to start the post-merge run: it is installed and on, and the token's merges
 * start none (`--workflow-token`).
 */
function startsPostMerge({ actor, rules, options }: Run): boolean {
  if (options.workflowToken !== true) return false;
  if (automation(rules.automations, "revert").state !== "on") return false;
  return existsSync(resolve(actor.context.cwd, FACTORY_WORKFLOWS.revert.path));
}

async function startPostMerge(run: Run, branch: string): Promise<void> {
  const { context, target } = run.actor;
  const { path } = FACTORY_WORKFLOWS.revert;
  if (!startsPostMerge(run)) return;
  try {
    await dispatchWorkflow(target, path, branch);
  } catch (error) {
    if (!isRefusal(error)) throw error;
    run.unwatched = true;
    for (const line of error.lines) context.error(logLine(line));
  }
}

async function mergeNow(run: Run, { pull, branch, decision }: JudgedPull): Promise<string> {
  const subject = `#${String(pull.number)}`;
  const act = { action: "merge" as const, subject, head: pull.head };
  const why = texts(decision.reasons);
  const merged: Acted<string> = await acting(run.actor, act, why, async () => {
    const { method } = run.rules.policy.autoMerge;
    const value = await mergePull(run.actor.target, pull, { method });
    return { value, done: `merged as ${value}` };
  });
  if ("refused" in merged) return `wait ${subject}: ${merged.refused}`;
  run.tip = merged.value;
  await startPostMerge(run, branch);
  return `merge ${subject}: ${merged.value}`;
}

async function armNow({ actor, rules }: Run, { pull, decision }: JudgedPull): Promise<string> {
  const subject = `#${String(pull.number)}`;
  const act = { action: "arm" as const, subject, head: pull.head };
  const armed = await acting(actor, act, texts(decision.reasons), async () => {
    await arm(actor.target, pull, rules.policy.autoMerge.method);
    return { value: true, done: "GitHub merges it once its rules are met" };
  });
  if ("refused" in armed) return `wait ${subject}: ${armed.refused}`;
  return `merge ${subject}: armed, GitHub merges it once its rules are met`;
}

/** An armed pull request the decision allows; a head pushed since the arming gets its own line. */
async function stayArmed({ actor }: Run, { pull }: JudgedPull): Promise<string> {
  const subject = `#${String(pull.number)}`;
  const own = ownArming(await readAudit(actor.target, now(actor)), pull.number);
  if (own !== null && own.head !== pull.head) {
    const act = { action: "arm" as const, subject, head: pull.head };
    await record(actor, act, "done", "still armed, judged again at this head");
  }
  return `merge ${subject}: is armed already`;
}

const now = ({ context }: Actor) => context.now().toISOString();

/** What the run does with a pull request the decision allows. */
function step(run: Run, { pull }: JudgedPull): "merge" | "arm" | "stay" | "wait" {
  if (pull.armed) return "stay";
  if (READY.has(pull.mergeState)) return "merge";
  const waits = pull.mergeState === "BLOCKED" || pull.mergeState === "BEHIND";
  // GitHub makes the merge of an armed one, with this token, and nobody would start its post-merge run.
  const arms = run.rules.policy.autoMerge.mode === "native" && !startsPostMerge(run);
  return arms && waits ? "arm" : "wait";
}

async function allowed(run: Run, judged: JudgedPull): Promise<string> {
  const { pull, tip } = judged;
  const subject = `#${String(pull.number)}`;
  if (tip !== run.tip) {
    return `wait ${subject}: the default branch moved since the checkout; the next run judges it`;
  }
  const next = step(run, judged);
  if (next === "wait") {
    return `wait ${subject}: GitHub does not merge it now (${pull.mergeState.toLowerCase()})`;
  }
  if (run.options.dryRun === true) return `merge ${subject}: dry run, would ${next}`;
  if (next === "stay") return stayArmed(run, judged);
  return next === "merge" ? mergeNow(run, judged) : armNow(run, judged);
}

/**
 * Switches off an auto-merge this automation armed. The one act whose line comes after it: a log
 * that cannot be written must not keep a merge armed that nobody allows any more.
 */
async function refused(run: Run, { pull, decision }: JudgedPull): Promise<string> {
  const { actor, options } = run;
  const subject = `#${String(pull.number)}`;
  const line = `wait ${subject}: ${texts(decision.reasons)}`;
  if (!pull.armed || ownArming(await readAudit(actor.target, now(actor)), pull.number) === null) {
    return line;
  }
  if (options.dryRun === true) return `${line}; dry run, would disarm it`;
  await disarm(actor.target, pull.id);
  const act = { action: "disarm" as const, subject, head: pull.head };
  await record(actor, act, "done", `no longer qualifies: ${codes(decision.reasons)}`);
  return `${line}; disarmed`;
}

/** The pull requests to judge, armed ones first: they can merge at any moment. */
async function numbersOf({ actor, options }: Run): Promise<number[]> {
  if (options.pr !== undefined) return [options.pr];
  const pulls = await openPulls(actor.target);
  const armed = pulls.filter((pull) => pull.armed);
  return [...armed, ...pulls.filter((pull) => !pull.armed)].map(({ number }) => number);
}

/**
 * Judges the open pull requests one at a time and prints one line each, `merge #<n>` or `wait #<n>`.
 * Exit 1 when something was not done although nobody refused it, never for a `wait`.
 */
export async function runMerge(options: MergeOptions, context: FactoryContext): Promise<number> {
  const { policy, actor } = actorOf("merge", options, context);
  const automations = readAutomations(context.cwd);
  const read = readLevel(options.github, actor.target.repo, context);
  const issue = await findIssue(actor.target, DEMOTION_LABEL, isDemotionNotice);
  const on = context.now().toISOString().slice(0, 10);
  const level = "unread" in read.level ? null : read.level.level;
  const run: Run = {
    actor: { ...actor, level },
    rules: { policy, automations, read, on, demotionIssue: issue?.number ?? null },
    options,
    tip: headCommit(context.cwd, context.env),
    unwatched: false,
  };
  const numbers = await numbersOf(run);
  if (numbers.length === 0) context.log("no open pull request");
  for (const number of numbers) {
    const judged = await judgePull(run.actor.target, run.rules, number);
    const line = await (judged.decision.merge ? allowed(run, judged) : refused(run, judged));
    context.log(logLine(line));
  }
  if (run.unwatched)
    context.error("factory merge: the post-merge run did not start; start it by hand");
  return run.unwatched ? 1 : 0;
}
