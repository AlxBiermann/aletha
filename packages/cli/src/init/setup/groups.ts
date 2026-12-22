import { GATE_CONFIG_PATH, GATE_GROUPS, emptyGroupFix, parseGateConfig } from "@aletha/core";
import type { GateGroup } from "@aletha/core";
import { inspect } from "./files.ts";

/** A published group without a check, and what to change under `checks` of the gate config. */
export interface MissingGroup {
  readonly group: GateGroup;
  readonly fix: string;
}

/**
 * The published groups that no check of the root's gate config is in; none without a config file.
 * Only a config `init` and `update` keep can lack one, and it is the repository's own: both name
 * what to add instead of changing it. The config must be one the reader accepts.
 */
export function missingGroups(root: string): readonly MissingGroup[] {
  const entry = inspect(root, GATE_CONFIG_PATH);
  if (entry.kind !== "file") return [];
  const { checks } = parseGateConfig(JSON.parse(entry.text));
  return GATE_GROUPS.filter((group) => !checks.some((check) => check.group === group)).map(
    (group) => ({ group, fix: emptyGroupFix(group) }),
  );
}
