// What `aletha factory revert` tells a person: one issue that keeps every entry until a person closes it
// (docs/architecture/factory.md, "The revert command").
import { MAIN_RED_LABEL, isMainRedNotice, mainRedNotice, revertBranch } from "@aletha/core";
import type { MainChange, RedResult, SmokeVerdict } from "@aletha/core";
import { failed, tryRecord } from "./act.ts";
import type { Actor } from "./act.ts";
import type { RemoteOptions } from "./audit.ts";
import { findIssue, notify } from "./issue.ts";
import { logLine } from "./remote.ts";
import type { Measured } from "./revert-input.ts";

export interface RevertOptions extends RemoteOptions {
  readonly commit: string;
  readonly results: string;
  readonly dryRun?: true | undefined;
  readonly workflowToken?: true | undefined;
}

/** How far a revert got: what the issue names when a call fails. */
interface Progress {
  /** The change taken up in the log. */
  change: MainChange | null;
  /** The pushed branch, and its pull request once it is open. */
  branch: string | null;
  pull: number | null;
  /** The revert is on the main line. */
  reverted: boolean;
}

/** Who acts and what was measured: enough to tell a person, whatever failed. */
export interface Case {
  readonly actor: Actor;
  readonly options: RevertOptions;
  /** What this run acts on: the result with those of the commit's other runs, once they were read. */
  readonly measured: Measured;
  /** What all runs of the commit said together. */
  readonly recorded: SmokeVerdict;
  readonly red: RedResult;
  readonly progress: Progress;
}

/** Tells a person in the one issue; always exit 1. Throws only when GitHub does not take the issue. */
export async function handOver(
  { actor, options, red, progress: { pull, branch } }: Case,
  how: { readonly reasons: readonly string[]; readonly candidates: readonly MainChange[] },
): Promise<number> {
  const { context } = actor;
  for (const reason of how.reasons) context.error(logLine(`a person decides: ${reason}`));
  if (options.dryRun === true) return 1;
  const notice = { ...mainRedNotice({ red, pull, branch, ...how }), label: MAIN_RED_LABEL };
  const told = await notify(actor, { ...notice, isOwn: isMainRedNotice, commit: options.commit });
  context.error(`issue ${MAIN_RED_LABEL}: #${String(told.number)}`);
  if (told.unrecorded !== null) context.error(logLine(`factory revert: ${told.unrecorded}`));
  return 1;
}

/** Closes the claim as failed and hands over: nothing was reverted. */
export async function stopped(run: Case, change: MainChange, reason: string): Promise<number> {
  const act = { action: "revert" as const, subject: change.commit, head: change.commit };
  const problem = await tryRecord(run.actor, act, "failed", reason);
  if (problem !== null) run.actor.context.error(logLine(`factory revert: ${problem}`));
  return handOver(run, { reasons: [reason], candidates: [change] });
}

/**
 * A change an earlier run took up. That run told a person, unless it was cut off: the issue gets an entry
 * when it does not name the revert's branch yet. A flake it names does not say that.
 */
export async function takenBefore(run: Case, change: MainChange, when: string): Promise<number> {
  const { context, target } = run.actor;
  const branch = revertBranch(change.commit);
  const reason = `${change.commit} was ${when}; nothing is reverted twice: look for the pull request from ${branch} and merge or close it`;
  const open = await findIssue(target, MAIN_RED_LABEL, isMainRedNotice);
  if (open?.body.includes(branch) !== true) {
    return handOver(run, { reasons: [reason], candidates: [change] });
  }
  context.error(logLine(`a person decides: ${reason}`));
  context.error(`issue ${MAIN_RED_LABEL}: #${String(open.number)} is open`);
  return 1;
}

/** Ends a run a call broke off: green, or a person is told how far it got. */
export async function brokenOff(found: Case, error: unknown): Promise<number> {
  const { actor, measured, progress } = found;
  const why = failed(error);
  actor.context.error(logLine(`factory revert: ${why}`));
  if (measured.verdict === "green") return 1;
  const { change, reverted } = progress;
  if (change === null) {
    return handOver(found, { reasons: [`the revert could not go on: ${why}`], candidates: [] });
  }
  if (!reverted) return stopped(found, change, `the revert could not go on: ${why}`);
  const reasons = [`it is reverted, but its author was not told on #${String(change.pr)}: ${why}`];
  return handOver(found, { reasons, candidates: [change] });
}
