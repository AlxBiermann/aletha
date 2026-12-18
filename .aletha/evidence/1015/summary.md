## Summary

Remove three allowances for ignored errors from the gate runner without changing which files it checks or writes. The runner now handles unavailable paths separately from unexpected failures. Its normal output, refusal messages and exit codes stay the same.

## Changes

- Keep each edited file once in input order. Resolve links in its directory, but skip a link at the file name and files outside the judged tree.
- Refuse the gate config as a results file, including its symbolic and hard links, before removing an old result. A failure to write after the checks remains a separate refusal.
- Remove two allowances for edited files and one for results. The baseline tool reported no other changes.
- Document the link checks in the gate feature map and add a refactoring recipe.

## After merge

none

## Risks and deviations

The feature map already had the date of this run. Its coverage is unchanged. The promoted CLI bundle is unchanged.

## Untested until merge

none
