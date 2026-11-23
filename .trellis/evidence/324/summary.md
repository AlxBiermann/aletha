## Summary

The to-dos at the top of every PR that waits for you said "Update branch" dismisses approvals, so you had to click it before approving. That is wrong: GitHub kept your approval on #211 across your "Update branch", and the bot's approval on #271 and #311 across the App's updates; only a push that changes the PR's own diff dismisses an approval (#225). The to-dos now say: approve, enable auto-merge, and click "Update branch" whenever the PR is behind, without approving again. `docs/architecture.md` says the same, with the measurement and what is still unknown.

## Changes

- The approval to-do now reads: approve as code owner, then click "Enable auto-merge"; GitHub squashes once the branch is up to date and the checks are green (when it already is, the button reads "Squash and merge").
- The "Update branch" to-do now says it keeps approvals and an enabled auto-merge, and names the two cases where the agent ships again instead (a conflict, or a red gate after an update); that re-ship dismisses every approval and cancels auto-merge, so you approve and enable auto-merge once more.
- `docs/architecture.md` ("Withdrawal", "Facts", "Catch-up (#157)"): a push that changes the diff dismisses every approval; a merge of `main` that leaves the diff unchanged keeps them; GitHub's documented sentences and this repo's measurement are cited.

## After merge

none

## Risks and deviations

- Not observed yet: an update performed by the App on a PR you approved as code owner (#211 was your own click; #271 and #311 carried bot approvals). GitHub's docs do not say whether it matters who performs the update; `docs/architecture.md` records this as unverified. #326 (`keep-current`) depends on it.
- The "Update branch" text differs from the first draft in the ticket: it also names the conflict case and tells you to ask the agent for the re-ship; the ticket was tightened before `start`.
- The same "Update branch" to-do also appears on the bypass and merge-by-hand paths; "do the first step again" refers to whatever the first to-do says there.

## Untested until merge

none
