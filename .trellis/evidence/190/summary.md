## Summary

`ship` used to treat a hiccup of its own GitHub call as a failed check: when `gh pr checks --watch` died on a network error, it reported "a check failed", exited and cancelled auto-merge on a PR whose checks were still running. Now only the list of checks decides whether a check failed. A call that fails without an answer is tried again after 15 seconds, within the wait's usual time limit; if GitHub still does not answer by then, `ship` stops with the error and leaves the PR exactly as it was, auto-merge still on.

## Changes

- After every watch call `ship` reads the check list; only a failed check there stops it and cancels auto-merge, as before.
- A watch or list call that fails without a failed check prints `ship: gh pr checks failed without a failed check (<error>); watching again` and tries again after 15 s.
- The same rule now covers every place that waits on a check: the first wait, the wait on the new head after a catch-up update, the human path's wait on required checks, and the wait for the `protected-paths` check.
- A failed `gh pr view` while waiting for the head, for GitHub's update or for the merge is tried again too (`ship: gh pr view failed (<error>); reading PR #<n> again`) instead of ending `ship`.
- At the deadline `ship` exits 1 with `could not read … within <limit>: <call> (<error>)` and a next step saying the PR stays as it is (auto-merge armed when this `ship` armed it) and the ticket In review; run `ship` again once GitHub answers.
- The check waits moved from `tools/ticket.mjs` into `tools/ticket/checks.mjs`, so tests drive them with a stub `gh` and a fake clock.

## After merge

none

## Risks and deviations

- Every failed read is retried until the deadline, whatever the error; a permanent error under the owner's login (an expired login, say) now takes up to 15 minutes to surface instead of failing at once. Under the App, a permission error still stops at once, before this code sees it.
- Under the App, a failed refresh of the App's token during a long wait (it is renewed when less than 10 minutes of its hour remain) still stops `ship` and cancels auto-merge: it happens inside the token code, before the retry. Filed as #220.
- When `gh pr checks --watch` itself runs out its 15 minutes, `ship` still stops and cancels auto-merge as before: that means checks that did not finish, not a failed call.
- A check the watch exits 0 on but the list reports as failed now reads `a check failed (log above)` instead of `the checks ended fail, not green`.
- The ticket text first meant only the checks wait; I applied the same rule to the `gh pr view` and `protected-paths` polls as briefed, and tightened the ticket before `start`.

## Untested until merge

A real network error against GitHub: the tests replay the error line from PR #187 through a stub `gh`.
