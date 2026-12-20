## Summary

The ticket asked for K-3's post-merge sample ordering as one pure `@aletha/core` operation that
reads the evidence audit's actual scores (#1110) instead of printed text. `orderPostMergeSample`
takes a caller's uniform draw of merged changes, the audit reports as `auditEvidence` returns them
and each merged bundle's digest, and returns the review order and its first `size` changes, the
weakest audited proof first. Nothing is excluded, approved or asked again, and without usable
advice the draw comes back unchanged.

## Changes

- `packages/core/src/post-merge-sample.ts`: `orderPostMergeSample({ draw, size, bundles, audits })` scores a change by the lowest unrounded probability over the proofs of its `evidence_issues` bundles, then sorts the scored changes into the slots the scored changes held, equal scores in draw order. Unscored changes keep their slots.
- A score counts only when the bundle bytes at the merged commit are the audited bytes: same issue, same #1109 digest, a proof id of that record. A PR number, change key or the audited commit is not enough. A squash that keeps the bytes keeps the scores.
- Skipped, malformed, non-finite, out-of-range and contradicting scores count as none and do not hide another proof's low score. A malformed audit or bundle, and a bundle named twice with different bytes, also count as none instead of throwing.
- `packages/core/src/index.ts` exports the operation and its input types.
- `packages/cli/src/evidence/post-merge-sample.test.ts` audits a scratch history with an in-memory replay through `decide`, squash-merges it, reads `aletha metrics changes` and orders it with no further request. A policy without `decisionModel` keeps the draw and writes nothing.
- `docs/architecture/metrics.md` has the new section "Post-merge sample order (K-3)" with inputs, binding, fallback and limits. The evidence map describes this consumer of the audit.

## After merge

none

## Risks and deviations

- The caller supplies each merged bundle's digest and proof ids. The CLI test gets them from `prepareEvidenceAudit` with `HEAD` at the merged commit, which sends nothing. No production caller exists yet: the Cockpit (#31) will be the first.
- `readChanges` is not on the metrics module entry, so the CLI test reads the merged changes from `aletha metrics changes --format csv` output instead of `ChangeRow` objects. The core test uses `changeRows` directly.
- `size` must be a non-negative integer; any other value throws a `RangeError` rather than being clamped.

## Untested until merge

none
