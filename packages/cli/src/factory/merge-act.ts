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
} from "@aletha/core";
import type { MergeReason, ListedPull } from "@aletha/core";
import { acting, failed } from "./act.ts";
import type { Actor } from "./act.ts";
import type { RemoteOptions } from "./audit.ts";
import { findIssue } from "./issue.ts";
import type { JudgedPull, Rules } from "./merge-input.ts";
import { READY, dispatchWorkflow, landedCommit, mergePull } from "./remote.ts";

export interface MergeOptions extends RemoteOptions {
  readonly pr?: number | undefined;
  readonly github: string;
  readonly dryRun?: true | undefined;
}

/** One run: who acts, by which rules, and what it has to report at its end. */
export interface MergeRun {
  readonly actor: Actor;
  readonly rules: Rules;
  readonly options: MergeOptions;
  /** The commit the default branch must be at: the checkout, then this run's own last merge. */
  tip: string;
  /** Why this run merges nothing more; null while it may. */
  halt: string | null;
  /** What was not done although it should have been; exit 1. */
  readonly problems: string[];
  /** Those of them that only a person can settle; they go into the issue. */
  readonly open: string[];
}

export const name = ({ number }: Pick<ListedPull, "number">) => `#${String(number)}`;
export const texts = (reasons: readonly MergeReason[]) =>
  reasons.map(({ text }) => text).join("; ");

/** Notes what a person has to settle. */
function leaveOpen(run: MergeRun, problem: string): void {
  run.problems.push(problem);
  run.open.push(problem);
}

/** Ends the run's merging because a call failed. */
function halt(run: MergeRun, why: string): void {
  run.halt = why;
  run.problems.push(why);
}

/** The open issue of the watch, null for none; not known is as good as open, and a problem. */
export async function readDemotionIssue(
  { target }: Actor,
  problems: string[],
): Promise<Rules["demotionIssue"]> {
  try {
    return (await findIssue(target, DEMOTION_LABEL, isDemotionNotice))?.number ?? null;
  } catch (error) {
    problems.push(`the watch's issue was not read: ${failed(error)}`);
    return "unread";
  }
}

/**
 * Starts the post-merge run when it is in use. A push starts it only sometimes: never with
 * `GITHUB_TOKEN`, nor when the merge's message, which an author wrote, holds `[skip ci]`.
 */
async function startPostMerge(run: MergeRun, { pull, branch }: JudgedPull): Promise<void> {
  const { actor, rules } = run;
  const { path } = FACTORY_WORKFLOWS.revert;
  if (automation(rules.automations, "revert").state !== "on") return;
  if (!existsSync(resolve(actor.context.cwd, path))) return;
  try {
    await dispatchWorkflow(actor.target, path, branch);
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
    if (parent !== run.tip) run.halt = "the default branch moved; the next run judges it";
    else if (isRevertCommit({ sha: commit, date: "", ...message })) {
      run.halt = "a revert was merged; the next run judges the level again";
    }
    run.tip = commit;
  } catch (error) {
    halt(run, `what the last merge landed on was not read: ${failed(error)}`);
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

/** Why the run does not merge an allowed pull request now; null when it does. */
async function waitsFor(run: MergeRun, { pull, tip }: JudgedPull): Promise<string | null> {
  if (tip !== run.tip) {
    run.halt ??= "the default branch moved since the checkout; the next run judges it";
  }
  if (run.halt !== null) return run.halt;
  if (!READY.has(pull.mergeState)) {
    return `GitHub does not merge it now (${pull.mergeState.toLowerCase()})`;
  }
  // The watch may have switched it off since this run began.
  const issue = await readDemotionIssue(run.actor, run.problems);
  if (issue === null) return null;
  run.halt =
    issue === "unread"
      ? "whether the watch switched it off was not read"
      : "the watch switched auto-merge off";
  return run.halt;
}

/** Merges what the decision allows, or says what it waits for. */
export async function allowed(run: MergeRun, judged: JudgedPull): Promise<string> {
  const why = await waitsFor(run, judged);
  if (why !== null) return `wait ${name(judged.pull)}: ${why}`;
  if (run.options.dryRun === true) return `merge ${name(judged.pull)}: dry run, would merge`;
  return mergeNow(run, judged);
}
