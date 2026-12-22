// `aletha factory merge`: merges what the merge decision allows, at the moment it decides (F-1;
// docs/architecture/factory.md, "The merge command"). It never arms GitHub's auto-merge, which would
// merge a later head nobody judged; it never approves, never bypasses a rule and never tries again what
// GitHub refused.
import { ATTENTION_LABEL, attentionNotice, isAttentionNotice } from "@aletha/core";
import type { Automations, ListedPull } from "@aletha/core";
import { GithubFailure, RateLimited } from "../github/index.ts";
import { actorOf, failed } from "./act.ts";
import { FactoryFailure, headCommit, readAutomations } from "./config.ts";
import type { FactoryContext } from "./config.ts";
import { notify } from "./issue.ts";
import { readLevel } from "./judged-level.ts";
import { allowed, name, readDemotionIssue, texts } from "./merge-act.ts";
import type { MergeOptions, MergeRun } from "./merge-act.ts";
import { judgePull } from "./merge-input.ts";
import { logLine, openPulls } from "./remote.ts";

export type { MergeOptions } from "./merge-act.ts";

/** The pull requests to judge, oldest first. */
async function targets({ actor, options }: MergeRun): Promise<ListedPull[]> {
  const pulls = await openPulls(actor.target);
  if (options.pr === undefined) return pulls;
  const named = pulls.filter(({ number }) => number === options.pr);
  if (named.length > 0) return named;
  throw new FactoryFailure(`factory merge: #${String(options.pr)} is no open pull request`);
}

/** Judges one pull request and acts; what cannot be read waits, and the next one is judged. */
async function judge(run: MergeRun, pull: ListedPull): Promise<string> {
  try {
    const judged = await judgePull(run.actor.target, run.rules, pull.number);
    if (judged.decision.merge) return await allowed(run, judged);
    return `wait ${name(pull)}: ${texts(judged.decision.reasons)}`;
  } catch (error) {
    // Either it was not read or the `intended` line was not written: nothing was done.
    const why = `nothing was done: ${failed(error)}`;
    run.problems.push(`${name(pull)}: ${why}`);
    // GitHub's words and the access the token lacks.
    if (error instanceof GithubFailure) run.problems.push(...error.lines);
    if (error instanceof RateLimited) run.halt ??= failed(error);
    return `wait ${name(pull)}: ${why}`;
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

/** The automations file; an invalid one is a problem, and nothing is on. */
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
  const demotionIssue = await readDemotionIssue(actor, problems);
  const on = context.now().toISOString().slice(0, 10);
  const run: MergeRun = {
    actor: { ...actor, level: "unread" in read.level ? null : read.level.level },
    rules: { policy, automations, read, on, demotionIssue },
    options,
    tip: headCommit(context.cwd, context.env),
    halt: null,
    problems,
    open: [],
  };
  if (policy.autoMerge.mode === "native") {
    context.log(
      "autoMerge.mode native is not used here: the factory merges directly, arms nothing",
    );
  }
  const pulls = await targets(run);
  if (pulls.length === 0) context.log("no open pull request");
  for (const pull of pulls) context.log(logLine(await judge(run, pull)));
  await tell(run);
  for (const problem of problems) context.error(logLine(`factory merge: ${problem}`));
  return problems.length === 0 ? 0 : 1;
}
