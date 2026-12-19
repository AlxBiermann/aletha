## Summary

Remove three Stage 0 exceptions from the ratchet without changing which rules or paths the gate accepts. Contributors still see the same line numbers and enforcer errors, and the same files require a human merge.

## Changes

- Check each rule's second column separately, reporting a missing token or each unknown enforcer on its original line.
- Return the first protected pattern before checking the case-sensitive allowlist. Print hits in input order, including quoted names from NUL-separated lists.
- Recognise `**` across directories only as a whole segment. Keep `*` and `?` within a segment and treat other characters literally.
- Remove the three entries from both baseline counts and values with `node tools/gate/checks/ratchet.mjs update`. Add the recipe to the refactoring playbook.

## After merge

none

## Risks and deviations

No drift in the three measurements from #1028: complexity 17 in `agents-md.mjs`, depth 4 in `protected-paths.mjs` and complexity 11 in `glob.mjs`. No other baseline entry changed. Stage 0 stays independent of the product; the supplemental `gate-protected-paths` drive compares their output and exit codes.

## Untested until merge

none
