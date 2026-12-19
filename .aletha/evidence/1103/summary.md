## Summary

Use `correctionShortlist(note, entries)` from `@aletha/core` to find up to 255 existing correction classes for a new note. The result contains only class names and their examples. The function makes no model request and does not change the queue or any CLI command.

## Changes

- Include singletons and classes with a rule. Keep every note, even when two entries refer to one incident.
- Exclude `unclassified`, `dismissed`, `revert` and `workaround-comment`. An empty or entirely excluded queue returns no candidates.
- Above 255 classes, count distinct words shared with the new note across each class name and its notes. Match lowercased Unicode letters and numbers, breaking ties by class name.
- Return the selected classes and each list of notes in code-unit order, independent of queue order.

## After merge

none

## Risks and deviations

none

## Untested until merge

none
