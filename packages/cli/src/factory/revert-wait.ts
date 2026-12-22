// How `aletha factory revert` waits for the checks of its own pull request
// (docs/architecture/factory.md, "The revert command").
import { REVERT_MINUTES } from "@aletha/core";
import type { PullState } from "@aletha/core";
import { TransientFailure } from "../github/index.ts";
import { READY, readPull } from "./remote.ts";
import type { Case } from "./revert-tell.ts";

/** Between two looks at the revert's checks. */
const CHECK_WAIT_MS = 10_000;

/** The revert's pull request. */
export interface Revert {
  readonly number: number;
  /** The pushed commit: nothing else is waited for or merged. */
  readonly head: string;
  /** The default branch. */
  readonly base: string;
}

/** Minutes since the first red result, one decimal. */
export function minutesSince({ measured, actor }: Case): number {
  const since = measured.redSince ?? actor.context.now();
  return Math.round((actor.context.now().getTime() - since.getTime()) / 6000) / 10;
}

/** What no waiting changes: why it stops, or that somebody merged exactly this revert. */
type Settled = { readonly stop: string } | { readonly merged: true };

function settledState(pull: PullState, { head, base }: Revert): Settled | null {
  const { state } = pull;
  if (pull.head !== head) {
    return {
      stop: `someone pushed to the revert's branch; its pull request is ${state.toLowerCase()}`,
    };
  }
  if (pull.base !== base) return { stop: "someone changed the base of the revert" };
  if (state === "MERGED") return { merged: true };
  if (state === "CLOSED") return { stop: "someone closed the revert" };
  const objections = pull.changesRequested + pull.openThreads;
  return objections > 0 ? { stop: "a reviewer objects to the revert" } : null;
}

/** Whether the revert is on the main line: `factory merge` or a person can come first. */
export async function isMerged({ actor }: Case, revert: Revert): Promise<boolean> {
  const { pull } = await readPull(actor.target, revert.number);
  const settled = settledState(pull, revert);
  return settled !== null && "merged" in settled;
}

/** How the revert stands: settled, `ready` to merge, or what it waits for. */
async function standing(run: Case, revert: Revert) {
  const { pull } = await readPull(run.actor.target, revert.number);
  const settled = settledState(pull, revert);
  if (settled !== null) return settled;
  const required = pull.checks.filter((check) => check.required && check.head === revert.head);
  if (required.some(({ state }) => state === "not green")) {
    return { stop: "a required check of the revert is red" };
  }
  if (!READY.has(pull.mergeState) || pull.unread.length > 0) {
    return { wait: "the revert's required checks or rules were not met" };
  }
  if (required.length === 0) return { wait: "no required check judged the revert" };
  if (required.every(({ state }) => state === "green")) return { ready: true as const };
  return { wait: "a required check of the revert did not end" };
}

/** `standing`, where GitHub giving no answer is one more thing to wait for. */
async function standingNow(run: Case, revert: Revert) {
  try {
    return await standing(run, revert);
  } catch (error) {
    if (!(error instanceof TransientFailure)) throw error;
    return { wait: "GitHub did not say how the revert stands" };
  }
}

/** Waits until the revert may merge, was merged, or may not within the ten minutes. */
export async function waitForChecks(
  run: Case,
  revert: Revert,
): Promise<Settled | { readonly ready: true }> {
  for (;;) {
    const now = await standingNow(run, revert);
    if (!("wait" in now)) return now;
    if (minutesSince(run) >= REVERT_MINUTES) {
      return { stop: `${now.wait} within ${String(REVERT_MINUTES)} minutes` };
    }
    await run.actor.context.wait(CHECK_WAIT_MS);
  }
}
