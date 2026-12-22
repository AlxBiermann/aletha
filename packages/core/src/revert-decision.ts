import { neverAutomatic } from "./never-auto-merge.ts";
import { protectedFiles } from "./policy-paths.ts";
import type { Policy } from "./policy.ts";
import type { SmokeVerdict } from "./smoke-result.ts";

// F-2, the revert decision (docs/architecture/factory.md, "The revert decision"): which one change
// turned the main line red, and when a person decides instead. Pure.

/** A change of the main line, as git and the recorded results show it. */
export interface MainChange {
  readonly commit: string;
  /** When it was merged, ISO 8601. */
  readonly mergedAt: string;
  readonly pr: number | null;
  readonly kind: "change" | "revert";
  /** The standing revert that undid it. */
  readonly revertedBy: string | null;
  /** The files it touched, a renamed one under both names. */
  readonly files: readonly string[];
  /** `red` only after a step failed twice; `unknown`: nothing was recorded, or not measured. */
  readonly state: "green" | "red" | "unknown";
}

export interface RevertInput {
  /** The commit that was measured, and its result with the second run of what failed. */
  readonly commit: string;
  readonly verdict: SmokeVerdict;
  /** First-parent changes, oldest first, up to the tip. */
  readonly changes: readonly MainChange[];
  readonly policy: Pick<Policy, "protectedPaths">;
  readonly now: Date;
}

export type RevertDecision =
  /** Nothing to do any more, and why; `undone`: the measured change, which a later revert undid. */
  | { readonly action: "none"; readonly why: string; readonly undone?: MainChange }
  /** The changes a person has to look at, oldest first, and every reason. */
  | {
      readonly action: "human";
      readonly reasons: readonly string[];
      readonly candidates: readonly MainChange[];
    }
  | { readonly action: "revert"; readonly change: MainChange };

const DAY_MS = 86_400_000;
/** The third revert within a day goes to a person: something else is wrong. */
const REVERTS_A_DAY = 2;
/** Changes looked back for a green one. */
export const LOOK_BACK = 30;

const short = (commit: string) => commit.slice(0, 7);

/** Why `change` is not reverted without a person; reasons are Aletha's words, without file names. */
function humanReasons({ changes, policy, now }: RevertInput, change: MainChange): string[] {
  const { files, commit } = change;
  const touched = new Set(files);
  const later = changes
    .slice(changes.indexOf(change) + 1)
    .filter((next) => next.files.some((file) => touched.has(file)));
  const kinds = [...new Set(neverAutomatic(files).map(({ kind }) => kind))];
  const recent = changes.filter(
    ({ kind, mergedAt }) => kind === "revert" && now.getTime() - Date.parse(mergedAt) < DAY_MS,
  );
  return [
    ...(change.kind === "revert" ? [`${short(commit)} is itself a revert`] : []),
    ...(change.pr === null ? [`${short(commit)} was not merged from a pull request`] : []),
    ...kinds.map((kind) => `it touches ${kind}, which no automation changes`),
    ...(protectedFiles(files, policy.protectedPaths).length > 0
      ? ["it touches a protected path"]
      : []),
    ...(later.length > 0
      ? [`${later.map((next) => short(next.commit)).join(", ")} changed the same files later`]
      : []),
    ...(recent.length >= REVERTS_A_DAY
      ? [`${String(recent.length)} reverts were merged in the last 24 hours`]
      : []),
  ];
}

/** What is decided without looking for the change: only a repeated failure is a reason to. */
function withoutSearch({ verdict, commit, changes }: RevertInput): RevertDecision | null {
  if (verdict === "red") return null;
  if (verdict === "green") return { action: "none", why: "the main line is green" };
  const reasons = [
    verdict === "flaky"
      ? "it failed and passed on the same commit: a flake is no reason to revert"
      : "the commit was not measured: nothing ran, or it was cut off",
  ];
  const candidates = changes.filter((change) => change.commit === commit);
  return { action: "human", reasons, candidates };
}

/** The red changes since the last green one, up to the measured one; or why nothing is searched. */
function sinceGreen({ commit, changes }: RevertInput): RevertDecision | readonly MainChange[] {
  const at = changes.findIndex((change) => change.commit === commit);
  if (at < 0) {
    return { action: "human", reasons: ["it is not on the default branch"], candidates: [] };
  }
  const healed = changes.slice(at + 1).find(({ state }) => state === "green");
  if (healed !== undefined) {
    return { action: "none", why: `the main line is green again at ${short(healed.commit)}` };
  }
  const upTo = changes.slice(0, at + 1);
  const green = upTo.map(({ state }) => state).lastIndexOf("green");
  if (green >= 0) return upTo.slice(green + 1);
  const reasons = ["no change before it is known to be green"];
  return { action: "human", reasons, candidates: upTo.slice(-LOOK_BACK) };
}

/** Why a person looks at `after`, whose last one is red, when nothing in it was reverted. */
function unsure(after: readonly MainChange[]): string {
  const first = after.find(({ state }) => state === "red");
  if (first === undefined || first !== after[0]) {
    return "several changes were merged between the last green and the first red result";
  }
  return `the main line was red before this change already, since ${short(first.commit)}`;
}

/** The measured commit is not the first one after the last green: what a person has to know. */
function laterRed(after: readonly MainChange[]): RevertDecision {
  const [undone] = after.flatMap(({ commit, revertedBy: by }) =>
    by === null ? [] : [{ commit, by }],
  );
  if (undone === undefined) {
    return { action: "human", reasons: [unsure(after)], candidates: after };
  }
  const by = short(undone.by);
  if (after.some(({ commit }) => commit === undone.by)) {
    const reasons = [`the main line is still red after ${by} reverted a change`];
    return { action: "human", reasons, candidates: after };
  }
  // Measured before the revert landed: the next result, with the revert, says more.
  return { action: "none", why: `${short(undone.commit)} was already reverted by ${by}` };
}

/**
 * Reverts the red `commit` only when it is the one change since the last green: its own run says what it
 * broke. A later red commit can have another cause, and a change nobody measured can be the cause as
 * well, so then all of them go to a person.
 */
export function revertDecision(input: RevertInput): RevertDecision {
  const early = withoutSearch(input) ?? sinceGreen(input);
  if ("action" in early) return early;
  const [change, ...more] = early;
  if (change === undefined) throw new Error("revertDecision: the commit has no red result");
  if (more.length > 0) return laterRed(early);
  const { revertedBy } = change;
  if (revertedBy !== null) {
    const why = `it was already reverted by ${short(revertedBy)}`;
    return { action: "none", why, undone: change };
  }
  const reasons = humanReasons(input, change);
  if (reasons.length > 0) return { action: "human", reasons, candidates: [change] };
  return { action: "revert", change };
}
