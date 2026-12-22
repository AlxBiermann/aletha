import type { PullReview, SnapshotPull } from "./github-snapshot.ts";
import { halfUp } from "./half-up.ts";
import { ciGap, pullOfChange } from "./metrics-ci.ts";
import type { CiData } from "./metrics-ci.ts";
import { dayOf, standingReverts } from "./metrics-reverts.ts";
import type { RevertsByTarget } from "./metrics-reverts.ts";
import type { ChangeRow } from "./metrics.ts";

// The North Star of the PRD, the trust quota: merged pull requests that went through without a
// review of their diff and were not reverted within 14 days, over all merged pull requests. Pure;
// the definition is in `docs/architecture/metrics.md`, "Trust quota".

/** A revert counts up to and including this many days after the merge. */
const TRUST_DAYS = 14;

export const TRUST_DECIMALS = { trust_rate: 4 } as const;

/** The trust columns of a summary window; all null when not measured. */
export interface WindowTrust {
  /** The changes of the sample merged without a diff review and not reverted in time. */
  readonly trust_changes: number | null;
  /** The window's merged pull requests that are at least `TRUST_DAYS` old on the row's day. */
  readonly trust_sample: number | null;
  /** The first over the second; null below `--min-sample` of them. */
  readonly trust_rate: number | null;
}

/** The parts of a snapshot the trust quota reads. */
export type TrustData = Pick<CiData, "since" | "until" | "pulls">;

/** The change history of a summary: its rows and per SHA the reverts that target it. */
interface TrustHistory {
  readonly rows: readonly ChangeRow[];
  readonly byTarget: RevertsByTarget;
}

/** The first and last UTC day of a window. */
interface Days {
  readonly first: string;
  readonly day: string;
}

/** `day` moved by `days`. */
function shifted(day: string, days: number): string {
  return new Date(Date.parse(day) + days * 86_400_000).toISOString().slice(0, 10);
}

/**
 * Why the trust quota of `first` to `day` cannot be measured from `data`: the snapshot does not
 * cover the days, or it was written before reviews were fetched. Null when it can.
 */
export function trustGap(data: TrustData, { first, day }: Days): string | null {
  const gap = ciGap(data, first, day);
  if (gap !== null) return gap;
  return data.pulls.some(({ review }) => review === undefined)
    ? "the snapshot holds no reviews; fetch it again"
    : null;
}

/**
 * Whether a merge of `mergedAt` went through without a review of its diff: no approval before it is
 * of kind `diff`, and a person merged it only on an approval. A person who merges without any
 * approval has looked at something nobody recorded; that is no trust, so it counts as a diff
 * review, and so does a merge by a deleted account.
 */
function withoutDiffReview({ mergedBy, approvals }: PullReview, mergedAt: string): boolean {
  const before = approvals.filter(
    ({ submittedAt }) => Date.parse(submittedAt) <= Date.parse(mergedAt),
  );
  if (before.some(({ kind }) => kind === "diff")) return false;
  return mergedBy === "bot" || before.length > 0;
}

/** Whether `row`, merged as `pull`, is in the numerator on the day `day`. */
function trusted(row: ChangeRow, pull: SnapshotPull, day: string, byTarget: RevertsByTarget) {
  if (pull.review === undefined || !withoutDiffReview(pull.review, pull.mergedAt)) return false;
  const last = shifted(dayOf(row), TRUST_DAYS);
  return !standingReverts(row.commit, day, byTarget).some((revert) => dayOf(revert) <= last);
}

const UNMEASURED: WindowTrust = { trust_changes: null, trust_sample: null, trust_rate: null };

/**
 * The trust columns of the window `days` from `data`. A change younger than `TRUST_DAYS` on the
 * window's last day can still be reverted in time, so it is in neither number; nor is a change
 * without a pull request in the snapshot (a direct push).
 */
export function windowTrust(
  { rows, byTarget }: TrustHistory,
  data: TrustData | null,
  days: Days,
  minSample: number,
): WindowTrust {
  if (data === null || trustGap(data, days) !== null) return UNMEASURED;
  const last = shifted(days.day, -TRUST_DAYS);
  const sample = rows.flatMap((row) => {
    if (row.kind !== "change" || dayOf(row) < days.first || dayOf(row) > last) return [];
    const pull = pullOfChange(data.pulls, row);
    return pull === null ? [] : [{ row, pull }];
  });
  const kept = sample.filter(({ row, pull }) => trusted(row, pull, days.day, byTarget)).length;
  const enough = sample.length >= Math.max(1, minSample);
  return {
    trust_changes: kept,
    trust_sample: sample.length,
    trust_rate: enough ? halfUp(kept, sample.length, TRUST_DECIMALS.trust_rate) : null,
  };
}

/**
 * The trust line of a `metrics summary` text block: the quota with its fraction, `-` and why, or why
 * the window is not measured (`data` null: no snapshot was given).
 */
export function windowTrustLine(
  { trust_changes: kept, trust_sample: sample, trust_rate: rate }: WindowTrust,
  data: TrustData | null,
  days: Days,
  minSample: number,
): string {
  if (kept === null || sample === null) {
    const why = data === null ? null : trustGap(data, days);
    return `  not measured: trust quota (${why ?? "needs a GitHub snapshot"})`;
  }
  const what = `${String(kept)} of ${String(sample)} pull requests at least ${String(TRUST_DAYS)} days old`;
  if (rate === null) {
    const why =
      sample === 0
        ? "none in the window"
        : `below the minimum sample of ${String(minSample)} pull requests`;
    return `  trust quota - (${what}: ${why})`;
  }
  return `  trust quota ${rate.toFixed(TRUST_DECIMALS.trust_rate)} (${what}, without a diff review or a revert within ${String(TRUST_DAYS)} days)`;
}
