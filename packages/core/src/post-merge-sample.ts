import type { EvidenceAuditScore, EvidenceAuditSkip } from "./evidence-audit.ts";
import type { ChangeRow } from "./metrics.ts";

// K-3's post-merge review sample, ordered by the weakest audited proof (#1112,
// docs/architecture/metrics.md, "Post-merge sample order"). Pure: the caller draws the eligible
// merged changes as before and hands over what it already holds; nothing here reads, asks, fetches
// or decides. A score only moves a change forward in the order: no change leaves the sample's
// population, and none is approved.

/** A merged change of the caller's draw, as `changeRows` identifies it. */
export type PostMergeCandidate = Pick<ChangeRow, "commit" | "pr" | "evidenceIssues">;

/** A bundle as read at a merged commit: #1109's digest of its exact bytes and its proof ids. */
export interface MergedBundle {
  /** The merged commit, full SHA: a `ChangeRow`'s `commit`. */
  readonly commit: string;
  readonly issue: number;
  /** The `digest` `prepareEvidenceAudit` gives for `issue` at `commit`. */
  readonly digest: string;
  /** The ids of the record's runs. */
  readonly proofs: readonly string[];
}

/** An audit as `auditEvidence` (#1110) returns it; its commit and calls are not read. */
export interface AuditedSnapshot {
  readonly issue: number;
  /** The digest of the snapshot the scores are about. */
  readonly digest: string;
  readonly results: readonly (EvidenceAuditScore | EvidenceAuditSkip)[];
}

export interface PostMergeSampleInput<C extends PostMergeCandidate> {
  /** The eligible changes in the order of the caller's uniform draw. */
  readonly draw: readonly C[];
  /** How many to review: a non-negative integer. */
  readonly size: number;
  readonly bundles: readonly MergedBundle[];
  readonly audits: readonly AuditedSnapshot[];
}

export interface PostMergeSample<C> {
  /** The first `size` changes of `order`. */
  readonly sample: readonly C[];
  /** Every change of the draw once: the review order. */
  readonly order: readonly C[];
}

/** Values by key, where a key given two different values holds none, also after a third. */
interface Agreed<V> {
  readonly values: Map<string, V>;
  readonly conflicts: Set<string>;
}

function agree<V>(agreed: Agreed<V>, key: string, value: V, same: (a: V, b: V) => boolean) {
  if (agreed.conflicts.has(key)) return;
  const known = agreed.values.get(key);
  if (known === undefined) agreed.values.set(key, value);
  else if (!same(known, value)) {
    agreed.values.delete(key);
    agreed.conflicts.add(key);
  }
}

/** A snapshot's identity: a positive issue and a digest. */
const bound = ({ issue, digest }: { issue: number; digest: string }) =>
  Number.isSafeInteger(issue) && issue > 0 && typeof digest === "string" && digest !== "";

/** The probability of each proof of each audited snapshot, keyed `<issue>\0<digest>\0<id>`. */
function scoresOf(audits: readonly AuditedSnapshot[]): Map<string, number> {
  const agreed: Agreed<number> = { values: new Map(), conflicts: new Set() };
  for (const audit of audits.filter(bound)) {
    for (const result of audit.results) {
      if ("skipped" in result || typeof result.id !== "string") continue;
      const { probability } = result;
      // `Number.isFinite` takes no string for a number, as `>=` would.
      if (!(Number.isFinite(probability) && probability >= 0 && probability <= 1)) continue;
      const key = `${String(audit.issue)}\0${audit.digest}\0${result.id}`;
      agree(agreed, key, probability, (a, b) => a === b);
    }
  }
  return agreed.values;
}

/** Each bundle by merged commit and issue; one named twice with other bytes or proofs by neither. */
function bundlesOf(bundles: readonly MergedBundle[]): Map<string, MergedBundle> {
  const agreed: Agreed<MergedBundle> = { values: new Map(), conflicts: new Set() };
  for (const bundle of bundles.filter(bound)) {
    if (typeof bundle.commit !== "string") continue;
    agree(
      agreed,
      `${bundle.commit}\0${String(bundle.issue)}`,
      bundle,
      (a, b) => a.digest === b.digest && a.proofs.join("\0") === b.proofs.join("\0"),
    );
  }
  return agreed.values;
}

/** The lowest score over every proof of every bundle of `candidate`; undefined without one. */
function supportOf(
  candidate: PostMergeCandidate,
  bundles: Map<string, MergedBundle>,
  scores: Map<string, number>,
): number | undefined {
  const probabilities = candidate.evidenceIssues.flatMap((issue) => {
    const bundle = bundles.get(`${candidate.commit}\0${String(issue)}`);
    return (bundle?.proofs ?? []).flatMap((id) => {
      const probability = scores.get(`${String(issue)}\0${bundle?.digest ?? ""}\0${id}`);
      return probability === undefined ? [] : [probability];
    });
  });
  return probabilities.length === 0 ? undefined : Math.min(...probabilities);
}

/**
 * The review order of `draw` and its first `size` changes. A change is scored by the lowest
 * probability over the proofs of its passing bundles (`evidenceIssues`) whose bytes, as read at
 * its merged commit, are the bytes an audit scored: same issue, same #1109 digest, a proof id of
 * that record. The commit an audit read, the PR and the change key are not enough, so a squash
 * that keeps the bytes keeps the scores and a changed transcript loses them. A skipped,
 * malformed, out-of-range or contradicted score counts as none and does not hide another proof's.
 * Scored changes take the slots of the scored changes in increasing score, equal scores in draw
 * order; an unscored change keeps its slot. Without a usable score the order is the draw.
 * Inputs are not changed; throws a `RangeError` for a `size` that is no non-negative integer.
 */
export function orderPostMergeSample<C extends PostMergeCandidate>(
  input: PostMergeSampleInput<C>,
): PostMergeSample<C> {
  const { draw, size } = input;
  if (!Number.isSafeInteger(size) || size < 0) {
    throw new RangeError(`post-merge sample: size ${String(size)} is no non-negative integer`);
  }
  const bundles = bundlesOf(input.bundles);
  const scores = scoresOf(input.audits);
  const supports = draw.map((candidate) => supportOf(candidate, bundles, scores));
  const scored = draw
    .flatMap((candidate, slot) => {
      const support = supports[slot];
      return support === undefined ? [] : [{ candidate, slot, support }];
    })
    .sort((a, b) => a.support - b.support || a.slot - b.slot);
  let next = 0;
  const order = draw.map((candidate, slot) =>
    supports[slot] === undefined ? candidate : (scored[next++]?.candidate ?? candidate),
  );
  return { sample: order.slice(0, size), order };
}
