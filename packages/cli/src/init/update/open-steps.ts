import { GATE_CONFIG_PATH, gateGroupName } from "@aletha/core";
import { missingGroups } from "../setup/groups.ts";
import { trackedSkillOf } from "../setup/plan.ts";
import { ruleTableStep } from "../setup/rule-table.ts";
import { quote } from "../setup/steps.ts";
import type { UpdatePlan } from "./plan.ts";

/** Whether `update` leaves the gate config as it is; one it writes has a check in every group. */
function keepsGateConfig({ states }: UpdatePlan): boolean {
  return states.some(({ path, state }) => path === GATE_CONFIG_PATH && state === "changed locally");
}

/**
 * One line per published group the kept gate config has no check in. Its required check fails on
 * every pull request, so `--check` calls the config behind until each has one, also after the
 * manifest recorded it as the repository's own.
 */
export function missingGroupLines(plan: UpdatePlan): string[] {
  if (!keepsGateConfig(plan)) return [];
  return missingGroups(plan.root).map(
    ({ group, fix }) =>
      `missing: ${GATE_CONFIG_PATH}: no check is in the group ${group}, so ${gateGroupName(group)} fails on every pull request: under checks ${fix}`,
  );
}

/**
 * The row to add when `AGENTS.md` holds the enforcement table and the kept gate config has no check
 * that keeps it current. No path is behind for it: the row is the repository's to add.
 */
export function missingTableRowLines(plan: UpdatePlan): string[] {
  if (!keepsGateConfig(plan)) return [];
  return ruleTableStep(plan.root, plan.inputs.cli).map(
    ([, row = ""]) =>
      `missing: ${GATE_CONFIG_PATH}: AGENTS.md holds the enforcement table, but no check keeps it current: under checks add ${row}`,
  );
}

/**
 * For a repository without a manifest (set up by 0.1.0, which wrote none): the changed files may
 * be Aletha's own older text or somebody's work, and nothing tells them apart. So the lines say how
 * to take today's text for all of them.
 */
export function unrecordedLines({ installed, inputs, states }: UpdatePlan): string[] {
  if (installed !== null) return [];
  const paths = states
    .filter(({ state, present }) => state === "changed locally" && present !== null)
    .map(({ path }) => trackedSkillOf(path) ?? path);
  if (paths.length === 0) return [];
  const repo = inputs.repo === null ? "" : ` --repo ${inputs.repo}`;
  return [
    `unrecorded: ${[...new Set(paths)].join(", ")}: no .aletha/installed.json says whether these are what an older aletha wrote or your own edits, so they stay as they are`,
    `unrecorded: to take today's text, move them out of the repository, run ${inputs.cli} init --cli ${quote(inputs.cli)}${repo}, and put your own edits back by hand`,
  ];
}
