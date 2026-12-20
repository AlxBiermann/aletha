## Summary

The ticket asked for an offline check of the evidence audit (#1110) on real merged proofs of this
repository, without asking any model. This branch adds a small reference file and a test: seven
merged proof runs are each asked twice, once with their own transcript and once with the
transcript of another issue's proof, through the real preparation, projection, matcher, secret
scan, audit and answer reader, with hand-written answers replayed in memory. Nothing changes for
a user of the CLI; the repository gains a repeatable pipeline check and a documented statement
that model accuracy is not measured.

## Changes

- `fixtures/evidence/audit-eval.json` names seven merged runs (#921 P4, #922 P3, #926 P3, #930 P4,
  #932 P4, #941 P1 and P2) by issue, proof id and sha256 of record and transcript, pairs each
  claim with a proof of another issue, and holds synthetic answers keyed by the sha256 of each
  exact request; it copies no transcript.
- `packages/cli/src/evidence/audit-eval.test.ts` reads those files by path, checks digests,
  record, proof id and transcript binding, and commits their exact bytes to a scratch repository,
  where `prepareEvidenceAudit` releases the original requests and `auditEvidence` asks them.
- The swapped requests are built in memory with the same projection, bounded matcher and scan;
  the 131-line drive transcript of #941 P1 is excerpted on both arms, so the matcher runs.
- Missing source, digest mismatch, unknown proof id, self-swap, a donor of the same issue,
  duplicate case, equal projected texts and an unmatched or unused replay key each refuse before
  any request; an unavailable answer is counted apart, never as a success or a zero.
- The test prints only the aggregate: original 4 supported, 1 unsure, 1 not shown, 1
  unavailable; swapped 1 supported, 1 unsure, 5 not shown; it ends in
  `model accuracy: not measured`.
- `docs/architecture/evidence.md` and the `evidence` feature map describe the recipe, the result
  and what the replay cannot measure.

## After merge

none

## Risks and deviations

- The ticket names #915 and #925 as examples. Their specific runs are vitest transcripts that hold
  a local home path and say little beyond a pass count, so seven runs of #921 to #941 with
  distinct refusal, acceptance and drive outputs were chosen instead.
- The swapped arm has no committed record, so it is not asked through `auditEvidence`: it gets
  the same advisor and `readEvidenceSupport` that `auditEvidence` applies per proof, and its
  request is scanned the way `audit-source.ts` scans a request, with the production scanner. The
  test requires that the in-memory projection of every original equals what
  `prepareEvidenceAudit` released.
- The answer keys are sha256 values of exact requests: a change to the projection's instructions
  or to one of the seven source files makes the test refuse until the manifest is updated by hand.

## Untested until merge

none
