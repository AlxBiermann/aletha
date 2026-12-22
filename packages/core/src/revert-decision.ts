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
  /** Nothing to do any more, and why. */
  | { readonly action: "none"; readonly why: string }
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
      ? "what failed passed on the second run: a flake is no reason to revert"
      : "the commit was not measured: nothing ran, or it was cut off",
  ];
  const candidates = changes.filter((change) => change.commit === commit);
  return { action: "human", reasons, candidates };
}

/**
 * The change to revert for the red `commit`: the first one after the last green, when everything
 * between them is known. One that nobody measured could be the cause as well, so then all of them go
 * to a person.
 */
export function revertDecision(input: RevertInput): RevertDecision {
  return withoutSearch(input) ?? searched(input);
}

function searched(input: RevertInput): RevertDecision {
  const { commit, changes } = input;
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
  if (green < 0) {
    const reasons = ["no change before it is known to be green"];
    return { action: "human", reasons, candidates: upTo.slice(-LOOK_BACK) };
  }
  const after = upTo.slice(green + 1);
  const red = after.findIndex(({ state }) => state === "red");
  const candidates = after.slice(0, red + 1);
  const [change] = candidates;
  if (change === undefined) throw new Error("revertDecision: the commit has no red result");
  if (candidates.length > 1) {
    const reasons = ["several changes were merged between the last green and the first red result"];
    return { action: "human", reasons, candidates };
  }
  const { revertedBy } = change;
  if (revertedBy !== null) {
    // The measured commit already holds the revert and is red all the same: that was not the cause.
    if (upTo.some((landed) => landed.commit === revertedBy)) {
      const reasons = [`the main line is still red after ${short(revertedBy)} reverted it`];
      return { action: "human", reasons, candidates: after };
    }
    return { action: "none", why: `it was already reverted by ${short(revertedBy)}` };
  }
  const reasons = humanReasons(input, change);
  if (reasons.length > 0) return { action: "human", reasons, candidates };
  return { action: "revert", change };
}
