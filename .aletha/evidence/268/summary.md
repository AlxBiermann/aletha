## Summary

After an auto-merge, `ship` marks the ticket Done by closing its issue, while GitHub closes the same issue for the merged PR. When GitHub won that race in the middle of the close call (#240, PR #267), `ship` stopped with an error after a successful merge, the issue kept its `status:in-review` label and the worktree stayed. Now a failed close is decided by one more read of the issue: if it is closed, `ship` removes the status labels, prints one line saying GitHub closed the issue first, prints `merged:` and, when it runs in a ticket worktree, removes that worktree in the same run. If the issue is still open, `ship` stops as before and names the issue and GitHub's error.

## Changes

- Label tracker: a close that fails while GitHub has already closed the issue counts as done; the status labels are removed and one line says what happened, for example `#240 was closed by GitHub first (gh issue close: GraphQL: Could not close the issue (closeIssue)); it counts as Done, its status labels are removed`.
- Label tracker: a close that fails on an issue that is still open refuses with `gh issue close … failed and #N is still open:` plus GitHub's message; if the issue cannot be read again either, the refusal names both failures. The labels stay, and running `ship` again repeats the write.
- `ship`'s last step prints that line before `merged:` and then removes the worktree as before.
- The project-board tracker is unchanged: Done there is a field value, and it closes no issue.

## After merge

none

## Risks and deviations

- Tightened before `start`: added proof P4 (the finish path of `ship` in a temporary linked worktree) and moved the static gate to P5; added `tools/ticket.mjs` and `tools/ticket/tracker/index.mjs` to the Scope, since `ship` has to print the new line and the tracker interface now says `ensureStatus` may return one.
- `finishMerged` in `tools/ticket.mjs` now takes its git calls and its output as an argument with the old behaviour as default, so the test can run it without a real `ship`.
- The order stays: close first, then remove the labels. A crash between the two leaves a closed issue with a status label, which the tracker already reads as Done; the next `ship` removes the label.
- `docs/architecture.md` was added to the Scope after `start`, at the reviewer's request: one sentence in the `github-labels` paragraph describes the new rule.

## Untested until merge

The race itself on GitHub: it was reproduced only with the stub `gh`, whose close fails after closing the issue, as GitHub's did on #240.
