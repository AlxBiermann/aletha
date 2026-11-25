import { z } from "zod";

/**
 * The three results a gate publishes (PRD H-2), in the order they are listed everywhere. A check
 * of the gate config joins one with its `group` key; a check without it belongs to none and still
 * decides the gate's exit code.
 */
export const GATE_GROUPS = ["guardrails", "evidence", "feature-map"] as const;

export type GateGroup = (typeof GATE_GROUPS)[number];

/** The `group` value as the gate config and the results file validate it. */
export const gateGroupSchema = z.enum(GATE_GROUPS, {
  error: `must be one of ${GATE_GROUPS.join(", ")}`,
});

/** The name a group is published under: `aletha/<group>`. */
export function gateGroupName(group: GateGroup): string {
  return `aletha/${group}`;
}

/** What a run says about a group. */
export type GroupConclusion = "success" | "failure" | "neutral";

/** A check of a group as a run saw it: its status, or `undefined` when the run did not select it. */
export type MemberStatus = "pass" | "skip" | "fail" | undefined;

/**
 * A group's conclusion from the statuses of all checks the config puts in it. `neutral`: the
 * config has no check in the group. `success`: every one of them ran green. Else `failure`: one
 * is red, was not selected by the run (`--only`, `--phase`), or was skipped (`--changed` found
 * none of its files changed). Fail closed: a check that was not judged never counts as green.
 */
export function groupConclusion(members: readonly MemberStatus[]): GroupConclusion {
  if (members.length === 0) return "neutral";
  return members.every((status) => status === "pass") ? "success" : "failure";
}
