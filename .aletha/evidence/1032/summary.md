## Summary

The ticket asked to split four validators of the evidence bundle and the review record into ordered checks, without changing what they accept or say. `validateRun` and `validateCriteria` in `tools/lib/evidence-bundle.mjs` and `validateFinding` and `validateReview` in `tools/review.mjs` now run one small check per field from a list, in the order the old code tested them. Nothing changes for a user of the repo: every message, its order, the refusals of a missing or malformed record and of another issue's record, and the stale-review refusal are the same. The four `complexity` counts and values of the two files leave the baseline.

## Changes

- `tools/lib/evidence-bundle.mjs`: a run is checked by `RUN_CHECKS` (id and duplicate id, claim, command, `expectExit`, `exitCode`, transcript path, hashes, `expectOutput`) and a `criteria.json` by `CRITERIA_CHECKS` (schema, issue, criteria text and hash, `frozenAt`, each change). The not-an-object refusal stays an early return.
- `tools/review.mjs`: a finding is checked by `FINDING_CHECKS` (unknown keys, severity, file, line, summary, resolution) and the record by `REVIEW_CHECKS` (unknown keys, schema, issue, reviewer, `changedHash` with the stale refusal, verdict, findings with "changes-requested" without findings). A missing record and a record that is no object are refused first, as before.
- `.aletha/baseline.json`: `node tools/gate/checks/ratchet.mjs update` removed `tools/lib/evidence-bundle.mjs` (`complexity` 2, values 16 and 11) and `tools/review.mjs` (`complexity` 2, values 13 and 12) from `counts` and `values`; no other entry changed.
- Add the recipe "Run a validator's field checks from an ordered table" to the refactoring playbook, citing #1032.

## After merge

none

## Risks and deviations

No baseline drift: only the two targets' entries went, and every other count and value matches `main`. The test files are unchanged. Checked once, not kept as a proof: the `origin/main` versions of the four validators and the new ones returned identical error lists for 12,054 generated valid and malformed bundles, criteria records and review records. `node .agents/skills/verify-aletha/scripts/drive.mjs evidence`, whose drive has Stage 0's reader accept real bundles, passed. The #1005 scratch-Git helper does not apply: this change adds no test and no repository.

## Untested until merge

none
