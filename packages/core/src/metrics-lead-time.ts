import type { SnapshotPull } from "./github-snapshot.ts";
import { pullOfChange } from "./metrics-ci.ts";
import type { ChangeLeadTime, ChangeRow, ChangesLeadTime } from "./metrics.ts";

// K-2 metrics from a GitHub snapshot: lead time, from the start of the work on a change to its
// merge. Pure; the definitions are in `docs/architecture/metrics-lead-time.md`. All arithmetic is
// in whole seconds and whole tenths of an hour, so no binary fraction can tip a rounding.

/** Whole seconds since the epoch of an ISO 8601 instant; a fraction of a second is dropped. */
const epochSeconds = (instant: string) => Math.floor(Date.parse(instant) / 1000);

/** `YYYY-MM-DDTHH:MM:SSZ` of whole epoch `seconds`. */
const instantOf = (seconds: number) => `${new Date(seconds * 1000).toISOString().slice(0, 19)}Z`;

/** `seconds` (0 or more) in hours, rounded half up to one decimal, computed in whole numbers. */
export function leadTimeHours(seconds: number): number {
  return Math.floor((seconds + 180) / 360) / 10;
}

/**
 * The lead time of `row`, merged as the snapshot PR `pull`. The start is the PR's `firstCommitAt`,
 * or its `createdAt` when that is earlier: a first commit dated after the PR opened means its
 * history was rewritten after opening (a force-push), and the work existed when it opened. No
 * start without a `firstCommitAt`; no hours when the start lies after the row's `mergedAt`
 * (skipped: a PR matched by number to an older commit, or clock skew).
 */
export function changeLeadTime(row: ChangeRow, pull: SnapshotPull): ChangeLeadTime {
  const opened = epochSeconds(pull.createdAt);
  const openedAt = instantOf(opened);
  if (pull.firstCommitAt === null) return { openedAt, startedAt: null, hours: null };
  const started = Math.min(epochSeconds(pull.firstCommitAt), opened);
  const seconds = epochSeconds(row.mergedAt) - started;
  return {
    openedAt,
    startedAt: instantOf(started),
    hours: seconds < 0 ? null : leadTimeHours(seconds),
  };
}

/**
 * The lead times of the changes (`kind` `change`) of `rows` that have a snapshot PR in `pulls`
 * (`pullOfChange`), by commit; a revert and a change without a PR are not in the map.
 */
export function changesLeadTime(
  pulls: readonly SnapshotPull[],
  rows: readonly ChangeRow[],
): ChangesLeadTime {
  const leadTimes = new Map<string, ChangeLeadTime>();
  for (const row of rows) {
    const pull = row.kind === "change" ? pullOfChange(pulls, row) : null;
    if (pull !== null) leadTimes.set(row.commit, changeLeadTime(row, pull));
  }
  return leadTimes;
}

/**
 * The nearest-rank `percent` percentile of `values`: the value at rank ⌈percent · n / 100⌉ (at
 * least 1) of the values sorted ascending, never an interpolation between two; null for none.
 */
export function nearestRank(values: readonly number[], percent: number): number | null {
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((percent * sorted.length) / 100));
  return sorted[rank - 1] ?? null;
}
