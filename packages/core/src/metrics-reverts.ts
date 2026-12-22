import type { ChangeRow } from "./metrics.ts";

// Which reverts stand on a day: what the revert rate and the trust quota of `metrics summary` are
// computed from. Pure; the definition is in `docs/architecture/metrics.md`.

/** Per commit SHA, the reverts that target it. */
export type RevertsByTarget = ReadonlyMap<string, readonly ChangeRow[]>;

/** The UTC day of a change row. */
export const dayOf = (row: ChangeRow) => row.mergedAt.slice(0, 10);

export function revertsByTarget(rows: readonly ChangeRow[]): RevertsByTarget {
  const byTarget = new Map<string, ChangeRow[]>();
  for (const row of rows) {
    if (row.kind === "revert" && row.reverts !== null) {
      byTarget.set(row.reverts, [...(byTarget.get(row.reverts) ?? []), row]);
    }
  }
  return byTarget;
}

/**
 * The reverts of `sha` that stand at the end of `day`: merged on or before `day` and not themselves
 * reverted by then. A revert or re-land after `day` changes nothing for `day`.
 */
export function standingReverts(sha: string, day: string, byTarget: RevertsByTarget): ChangeRow[] {
  return (byTarget.get(sha) ?? []).filter(
    (revert) => dayOf(revert) <= day && standingReverts(revert.commit, day, byTarget).length === 0,
  );
}
