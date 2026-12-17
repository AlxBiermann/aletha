## Summary

Simplify protected path matching and filename display without changing which files need a human merge. The CLI still reports the first matching pattern, quotes ambiguous names and returns the same exit codes as Stage 0.

## Changes

- Isolate the whole-segment check for `**` without changing which directories it matches.
- Keep the human merge decision separate from printing and escaping filenames.
- Remove the two complexity exceptions and document the refactoring recipe.

## After merge

none

## Risks and deviations

No baseline drift: the updater removed only the two listed complexity counts and their values. All four test files are unchanged.

## Untested until merge

none
