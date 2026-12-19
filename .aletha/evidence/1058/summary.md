## Summary

Consumers need a way to accept more findings from a reviewed config or linter upgrade without letting an ordinary lockfile change raise known counts. `aletha ratchet check --reviewed-upgrade <mode>` verifies the exact change approved on the protected default branch. The option is off by default and writes nothing.

## Changes

- The check pins `refs/remotes/origin/main` once and verifies that the proposal was added alone on its stated first parent. Both commits must protect the proposal and every approved edit.
- The consuming branch must delete the proposal, install exactly the approved config or pin blobs listed by the trusted row and commit the exact measured baseline, including cleared rules. Dirty checkouts and extra edits fail.
- `static` and `exec` select a single row. With both rows, use `static+exec` and `exec+static` respectively. Each checks only its own reports, including decreases, against the same joint target and prints the approved increases.
- Proposal edits, even ignored local proposals, and cancellation grant no new rules. Ordinary work keeps conditional new-rule admission, and the approval cannot be reused after consumption.

## After merge

none

## Risks and deviations

- The reports cannot distinguish an omitted clean tool from one that found nothing. The owner must reproduce every pinned run before approving the proposal and require all configured rows. A later merge invalidates an unused approval.
- Use an unfiltered checkout. The check never runs external Git filters to decide whether a config changed. It accepts exact blob bytes or Git's built-in checkout conversions and refuses ambiguous local changes.
- This is the read-only check. The scratch repos install the expected target from a separate all-tools run. The writer is #1059; this change does not promote a bundle, change generated gates or edit this repository's baseline.

## Untested until merge

none
