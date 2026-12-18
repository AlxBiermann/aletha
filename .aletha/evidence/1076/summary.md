## Summary

Use `readNoul` and `readChoice` from `@aletha/core` to interpret validated decision answers without treating uncertainty as advice. Both readers are pure: they make no model calls and change no policy or gate.

## Changes

- `readNoul(p, noBelow, yesAbove)` returns `no` below 0.3 and `yes` above 0.7 by default. Both cutoffs are independently adjustable and both exact boundaries return `unsure`.
- `readChoice(answer, anyFits, minProbability)` returns `null` unless the companion Noul answer reads `yes` and the selected option reaches the minimum probability (default 0.7). It returns the option name on success and ignores the separate confidence field.

## After merge

none

## Risks and deviations

none

## Untested until merge

none
