## Summary

The three hook launchers now distinguish unreadable input and invalid arguments from an unexpected launcher failure. Edits and session starts still go ahead. A fresh stop still needs a verdict, and a known continuation can finish even if the launcher fails.

## Changes

- Treat a failed stdin read as empty input and report invalid arguments with the existing usage line.
- Treat malformed JSON as no continuation marker or no verdict, depending on which input failed.
- Report unexpected failures by type instead of printing the error message. With no verdict, hold a fresh stop rather than let Claude Code interpret silence as approval.
- Remove seven swallowed catches from the baseline: two in edit, two in start and three in stop. Add the recipe to the refactoring playbook.

## After merge

none

## Risks and deviations

No baseline drift. The launchers had no measured values to remove. The tests and vendored bundle are unchanged. Review added P7 to check unexpected argument parser failures, including the exit status for a fresh stop and a continuation.

## Untested until merge

none
