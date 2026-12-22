// `aletha factory merge`: merges, or arms GitHub's auto-merge for, what the merge decision allows
// (F-1; docs/architecture/factory.md, "The merge command"). It never approves, never bypasses a rule
// and never tries again what GitHub refused.
import { ATTENTION_LABEL, attentionNotice, isAttentionNotice } from "@aletha/core";
import type { Automations, OpenPull } from "@aletha/core";
import { GithubFailure, RateLimited } from "../github/index.ts";
import { actorOf, failed } from "./act.ts";
import { FactoryFailure, headCommit, readAutomations } from "./config.ts";
import type { FactoryContext } from "./config.ts";
import { notify } from "./issue.ts";
import { readLevel } from "./judged-level.ts";
import { allowed, readDemotionIssue, refused, switchOff } from "./merge-act.ts";
import type { MergeOptions, MergeRun } from "./merge-act.ts";
import { judgePull } from "./merge-input.ts";
import { logLine, openPulls } from "./remote.ts";

export type { MergeOptions } from "./merge-act.ts";

/** The pull requests to judge, armed ones first: they can merge at any moment. */
async function targets({ actor, options }: MergeRun): Promise<OpenPull[]> {
  const pulls = await openPulls(actor.target);
  if (options.pr !== undefined) {
    const named = pulls.filter(({ number }) => number === options.pr);
    if (named.length > 0) return named;
    throw new FactoryFailure(`factory merge: #${String(options.pr)} is no open pull request`);
  }
  return [...pulls.filter((pull) => pull.armed), ...pulls.filter((pull) => !pull.armed)];
}

/** Judges one pull request and acts; what cannot be read is refused, so its own arming ends. */
async function judge(run: MergeRun, pull: OpenPull): Promise<string> {
  let judged: Awaited<ReturnType<typeof judgePull>>;
  try {
    judged = await judgePull(run.actor.target, run.rules, pull.number);
  } catch (error) {
    const why = `it could not be read: ${failed(error)}`;
    run.problems.push(`#${String(pull.number)}: ${why}`);
    if (error instanceof RateLimited) run.halt ??= failed(error);
    return refused(run, pull, why);
  }
  if (!judged.decision.merge) return refused(run, judged.pull, judged.decision.reasons);
  try {
    return await allowed(run, judged);
  } catch (error) {
    // The `intended` line was not written, so nothing was done.
    const why = `nothing was done: ${failed(error)}`;
    run.problems.push(`#${String(pull.number)}: ${why}`);
    // GitHub's words and the access the token lacks.
    if (error instanceof GithubFailure) run.problems.push(...error.lines);
    return `wait #${String(pull.number)}: ${why}`;
  }
}

/** Disarms what this run armed when the watch switched auto-merge off meanwhile. */
async function lookAgain(run: MergeRun): Promise<void> {
  if (run.armed.length === 0 || run.options.dryRun === true) return;
  if ((await readDemotionIssue(run.actor)) === null) return;
  for (const pull of run.armed) {
    const off = await switchOff(run, pull, "the watch switched auto-merge off");
    run.actor.context.log(`#${String(pull.number)}: the watch switched auto-merge off; ${off}`);
  }
}

/** Tells a person what the run left open; when that fails too, the exit code and the output do. */
async function tell({ actor, open, problems, tip }: MergeRun): Promise<void> {
  if (open.length === 0) return;
  const label = ATTENTION_LABEL;
  try {
    const notice = { ...attentionNotice(open), label, isOwn: isAttentionNotice, commit: tip };
    const { number, unrecorded } = await notify(actor, notice);
    problems.push(`a person was told in #${String(number)}`);
    if (unrecorded !== null) problems.push(`the audit log lacks that: ${unrecorded}`);
  } catch (error) {
    problems.push(`no issue labelled ${label} could be written: ${failed(error)}`);
  }
}

/** The automations file; an invalid one is a problem, and nothing is on: what was armed is disarmed. */
function automationsOf({ cwd }: FactoryContext, problems: string[]): Automations | null {
  try {
    return readAutomations(cwd);
  } catch (error) {
    if (!(error instanceof FactoryFailure)) throw error;
    problems.push(...error.lines);
    return null;
  }
}

/**
 * Judges the open pull requests one at a time and prints one line each, `merge #<n>` or `wait #<n>`.
 * Exit 1 when something was not done although it should have been, never for a `wait` alone.
 */
export async function runMerge(options: MergeOptions, context: FactoryContext): Promise<number> {
  const { policy, actor } = actorOf("merge", options, context);
  const problems: string[] = [];
  const automations = automationsOf(context, problems);
  const read = readLevel(options.github, actor.target.repo, context);
  const demotionIssue = await readDemotionIssue(actor);
  const on = context.now().toISOString().slice(0, 10);
  const run: MergeRun = {
    actor: { ...actor, level: "unread" in read.level ? null : read.level.level },
    rules: { policy, automations, read, on, demotionIssue },
    options,
    tip: headCommit(context.cwd, context.env),
    halt: null,
    armed: [],
    problems,
    open: [],
  };
  const pulls = await targets(run);
  if (pulls.length === 0) context.log("no open pull request");
  for (const pull of pulls) context.log(logLine(await judge(run, pull)));
  await lookAgain(run);
  await tell(run);
  for (const problem of problems) context.error(logLine(`factory merge: ${problem}`));
  return problems.length === 0 ? 0 : 1;
}
