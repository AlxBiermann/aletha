## Summary

The daily metrics job still ends its rows yesterday when a snapshot is missing or malformed. For an older snapshot, it still excludes the partially fetched day. The snapshot reader now handles malformed JSON without mistaking unexpected errors for missing dates.

## Changes

- Handle an absent snapshot before parsing and check each field for a string after parsing. Only a JSON syntax error triggers the parse fallback.
- Keep the existing rules for restoring a longer snapshot after a rate limit. Other fetch failures and a missing `fetched` line still exit 1.
- Remove the one `aletha/no-swallowed-catch` allowance for `tools/ci/metrics-fetch.mjs` and add the recipe for #1036. The baseline update found no other reductions.

## After merge

none

## Risks and deviations

Main added recipes and lowered the baseline for #1015, #1013 and #1025. Both shared files conflicted. I kept all three recipes, appended #1036 and ran `node tools/gate/checks/ratchet.mjs update` on main's baseline to preserve its reductions.

## Untested until merge

none
