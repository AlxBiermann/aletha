## Summary

Remove three lint exceptions from the feature map and skill checks without changing the rules.
Malformed values still point to the same keys and lines, and skill links that do not resolve or
leave the repository are still refused. All 87 tests in the five unchanged suites and all four
feature drives passed.

## Changes

- Decode double-quoted values separately and report invalid JSON escapes without quoting parser errors.
- Check for placeholders across the file, but read section headings only in the body outside code fences.
- Distinguish a path that cannot be resolved from an unexpected failure in `aletha skills lint`.
- Remove just the two catch exceptions and one complexity exception from the baseline.
- Refresh the four feature maps and add a refactoring recipe for keeping the key and line of a bad value.

## After merge

none

## Risks and deviations

No target drift: the three counts and the complexity value of 15 matched the ticket. The baseline
updater removed only those entries. Three maps already had the drive date, so their notes changed
without changing the date.

## Untested until merge

none
