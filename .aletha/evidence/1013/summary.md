## Summary

Remove seven allowed violations from the evidence code without changing how proofs run. The same commands, artifacts and records still pass or fail with the same diagnostics. The ratchet now rejects a return of any of these violations.

## Changes

- Separate the proof id, claim and command from the flags that set exit and output expectations.
- Keep missing artifacts distinct from directories and links, and check only the signature bytes actually read.
- Report malformed rounds at their original line numbers. Count a moved record as unchanged only when rewriting its transcript paths makes the records equal.
- Document the file checks in a refactoring recipe and clarify how the CLI reads command arguments.

## After merge

none

## Risks and deviations

No baseline drift: the update removed one complexity allowance and six unclassified catches across the six listed files. The evidence map already had the date of the new drive. No tests or vendored bundles changed.

## Untested until merge

none
