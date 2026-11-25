## Summary

The ticket asked for the first K-2 metrics command: a table of every merged change on a branch, with its PR number, whether it was reverted, and whether it shipped with passing evidence, built from git alone. `trellis metrics changes` now prints that table as text with totals or as CSV with a fixed header that later metrics tickets only append to. On this repo's history up to `788349d` it reports 71 changes, 70 with evidence, no reverts.

## Changes

- New command `trellis metrics changes [--ref <ref>] [--format text|csv]`: one row per first-parent commit of the branch (default `main`), oldest first; squash merges and merge commits both work.
- Reverts are matched to what they undo (by `This reverts commit <sha>`, by GitHub's `Reverts owner/repo#n`, or by the quoted subject); a revert of a revert puts the change back; reverts that name nothing are counted as unresolved.
- Evidence status per change: `yes` when a bundle the commit added or changed passes the product's bundle check and all its runs exited as expected, `invalid` when bundles changed but none passes, `no` otherwise; media evidence when a passing bundle has a screenshot or video.
- The CSV header is a documented contract (`docs/architecture.md`, section "Metrics"); the columns git cannot fill (lead time, CI runs, CI minutes, tokens) stay empty, and the text output says which ones need the GitHub API.
- Refusals with exit 1: a shallow clone, a partial clone, an unknown ref, an unknown format, a directory outside a git repository.
- The command stays offline and never starts a program from the repository it reads: git runs with signatures, external diff, textconv, fsmonitor, pager, replace objects and lazy fetch off.

## After merge

none

## Risks and deviations

- Beyond the ticket, the review found that a partial clone (`git clone --filter`) would make git fetch missing bundle files from the network on its own; such a clone is now refused, and lazy fetching is switched off. Covered by a unit test, not by a proof criterion.
- Before starting I tightened the ticket: added the shallow-clone refusal and its proof (P7), the "not measured" line, the no-program rule, and a broader unit-test criterion (P6). Bundles are read with `git cat-file blob` instead of `git show` (same count of calls, but `cat-file` never runs a textconv).
- `parseCommitLog` from `correct collect` is not reused: its record has no place for the changed paths and the exact commit time, so the log of this command has its own small parser in core.
- A rebase merge counts each rebased commit as a change; only the commit carrying the bundle has evidence. Documented in the docs and the feature map.
- `reverted_by` names the earliest revert that is not itself reverted when several reverts target the same commit.

## Untested until merge

none
