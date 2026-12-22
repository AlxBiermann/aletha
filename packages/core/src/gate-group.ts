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
export type GroupConclusion = "success" | "failure";

/**
 * What to change under `checks` of `.aletha/gate.json` so that a group without a check has one, in
 * terms of the rows `aletha init` plans: printed by the check run of an empty group and by the next
 * steps of `init`.
 */
const EMPTY_GROUP_FIX: Readonly<Record<GateGroup, string>> = {
  guardrails:
    'add `"group": "guardrails"` to the rows `skills`, `corrections` and, where there is one, `ratchet`',
  evidence: 'add the row `{ "id": "evidence", "use": "aletha/evidence", "group": "evidence" }`',
  "feature-map": 'add `"group": "feature-map"` to the rows `feature-map` and `map-drift`',
};

/** How a gate config without a check in `group` gets one (`EMPTY_GROUP_FIX`). */
export function emptyGroupFix(group: GateGroup): string {
  return EMPTY_GROUP_FIX[group];
}

/** A check of a group as a run saw it: its status, or `undefined` when the run did not select it. */
export type MemberStatus = "pass" | "skip" | "fail" | undefined;

/**
 * A group's conclusion from the statuses of all checks the config puts in it. `success`: there is
 * at least one, and every one of them ran green. Else `failure`: the config has no check in the
 * group, or one is red, was not selected by the run (`--only`, `--phase`), or was skipped
 * (`--changed` found none of its files changed). Fail closed: what was not judged never counts as
 * green, and there is no third conclusion, because GitHub lets `neutral` and `skipped` satisfy a
 * required check.
 */
export function groupConclusion(members: readonly MemberStatus[]): GroupConclusion {
  const judged = members.length > 0 && members.every((status) => status === "pass");
  return judged ? "success" : "failure";
}
