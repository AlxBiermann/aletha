## Summary

Count each advisory call once in `aletha metrics changes` and `aletha metrics summary`. The first eligible change gets the reported input and output tokens, even when later bundles repeat the call. Reports show known counts and flag incomplete measurements in text instead of treating missing usage as zero.

## Changes

- Match calls to the ticket in the passing bundle, not to the PR number. A new ID counts even if the time, model and counts match a previous call.
- Reject the entire usage file on a ticket mismatch or conflicting ID, without losing earlier charges or reserving new IDs from that file.
- Keep the existing session counts and model order. The mixed fixture reports 9,579 tokens, including 14 for `kev-1`, with no USD value.
- Count measured changes, including explicit zeros, toward the daily minimum sample. Replay checks cover the whole history before any window is selected.
- Leave costs unavailable for changes and windows with new advisory calls, even local calls. CSV columns and JSON schemas 1–4 stay unchanged.

## After merge

none

## Risks and deviations

- Only committed usage in passing changed bundles is visible. This does not activate a writer, fetch data, change budgets or promote the protected CLI.
- Added the shared Git fixture and its test entry under `packages/cli/src/testing/` to the ticket Scope. Both test files stay within the 600-line limit without a baseline or gate change.

## Untested until merge

none
