## Summary

When `ship` gave up waiting for the `protected-paths` check, it always told the agent to inspect the Actions tab and ship again. If GitHub dropped the PR's events, so that no check run exists at all, shipping again starts nothing (the outage on PR #696). Now the refusal tells the two cases apart: without any check run it says to close and reopen the PR (or push a commit), then ship again; with a run that did not finish it keeps the old advice.

## Changes

- `ship`'s protected-paths timeout with no check run of `protected-paths` on the head says: no check run exists, a re-ship of an unchanged branch starts no workflow, so close and reopen the PR (or push a commit), then ship again.
- With a run that exists but did not complete, the refusal is unchanged: inspect the Actions tab (workflow protected-paths), then ship again.

## After merge

none

## Risks and deviations

- A head whose only `protected-paths` runs were cancelled still gets the Actions tab advice: a run exists there, as the ticket's second case says.

## Untested until merge

- The new refusal fires only after a real 15-minute wait on a head without runs; the tests drive it with a fake clock and a stub `gh`.
