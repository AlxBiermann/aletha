## Summary

Keep rejecting malformed Electron layout patterns by key without hiding unexpected errors. The preset still returns the same seven rules, or nine when the layout includes shared code.

## Changes

- Report a regular expression syntax error against its layout key and let other failures propagate.
- Remove the one swallowed-error allowance for this validator. The baseline had no measured value for it and no other counts changed.
- Document the pattern check and refresh the Electron preset verification date.

## After merge

none

## Risks and deviations

none

## Untested until merge

none
