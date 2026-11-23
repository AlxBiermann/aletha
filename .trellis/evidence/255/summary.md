## Summary

The ticket asked for lead time ("Durchlaufzeit"), from the start of the work on a change to its merge, read from the GitHub snapshot that `trellis metrics fetch` writes. With `--github <file>`, `trellis metrics changes` now fills `started_at`, `opened_at` and `lead_time_hours` for every merged change that has a PR in the snapshot, and `trellis metrics summary` fills `lead_time_n`, `lead_time_p50_hours` and `lead_time_p90_hours` per day. Without `--github` both commands print exactly what they printed before.

## Changes

- A change's work starts at its PR's first commit (in this repo the commit `ticket.mjs start` makes), or at the PR's opening when the first commit is dated later (a force-push rewrote the history after opening).
- `lead_time_hours` is `merged_at − started_at`, counted in whole seconds and rounded half up to one decimal, so every machine prints the same digits; empty without a PR or a first commit, and empty when the start lies after the merge (counted as skipped).
- `metrics changes --github` text appends `lead_time_hours=<h>` to each line and adds a line saying how many changes have a lead time and why the others have none.
- `metrics summary --github` counts the window's changes with a lead time (by merge day) and gives p50 and p90 as nearest-rank percentiles (always a real value from the list, never an average of two); both stay empty below `--min-sample` and for windows the snapshot does not cover, and the text says why.
- Reverts count as changes for neither table.
- The docs section "Metrics" gains a "Lead time" part, and both feature maps and drivers cover the new columns.

## After merge

none

## Risks and deviations

- Tightened before `start`: the ticket said the start is `firstCommitAt`; it is now `firstCommitAt` or the PR's opening, whichever is earlier, so a force-push after opening no longer shortens the lead time. The driver's fixture therefore shows a PR whose first commit is dated after its opening instead of one whose start lies after its merge; the skipped case is covered by unit tests.
- The end of the lead time is the change's `merged_at` from git (GitHub sets it to the merge time), so it agrees with the columns of the same row.
- Known limits: the author date is set by the client and kept by a rebase, so a branch built on an old commit looks older than it is; the time a ticket waits in the backlog is not lead time.

## Untested until merge

none
