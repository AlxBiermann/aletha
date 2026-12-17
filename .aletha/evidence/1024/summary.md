## Summary

Keep recording usage when a transcript contains an incomplete line, but reject malformed records in a saved usage file. The readers now distinguish invalid JSON from unexpected failures without printing the malformed text. Session selection, per-model totals and command exits stay the same.

## Changes

- Keep skipping invalid JSON in session headers, subagent tool calls and transcript usage. Catch only `SyntaxError` and rethrow other failures.
- Keep reporting each malformed usage record by line number and check valid JSON against the existing schema.
- Remove four swallowed-catch violations from the baseline and document the recipe for future refactors.

## After merge

none

## Risks and deviations

No baseline drift: the three files had the expected counts of one, one and two. The ratchet update lowered only those counts.

## Untested until merge

none
