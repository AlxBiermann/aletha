## Summary

Remove three metrics exceptions from the ratchet baseline without changing what the commands report. Malformed input still gets the same refusal or fallback, but unexpected errors no longer look like bad data. API calls, CSV columns and summary schema 4, including `baseline_violations`, stay unchanged.

## Changes

- Keep a missing job cache silent and explain why an unreadable file or malformed JSON supplied no runs to reuse.
- Distinguish a malformed `--api-url` from a valid URL whose origin or credentials are not allowed.
- Keep invalid evidence JSON from counting as passing evidence or media evidence.
- Record the refactoring recipe and refresh the verification dates for `metrics changes`, `metrics fetch` and `metrics summary`.

## After merge

none

## Risks and deviations

No drift in the three targets. The ratchet update removed one `aletha/no-swallowed-catch` count from each file and nothing else. None had a measured value to remove.

## Untested until merge

none
