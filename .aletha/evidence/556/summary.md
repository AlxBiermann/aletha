## Summary

Three fixes to the ticket tool, folded from #421, #220 and #196. `next` and `start` now judge a blocker the tracker already holds from its tracker item and call `gh issue view` only for one it does not hold. In `ship`'s wait loops, an App token refresh that got no answer (network error, 5xx) is a failed read: `ship` reads again until the wait's deadline and then leaves the PR armed, instead of stopping and cancelling auto-merge. `ship` now prints one line `ship: outside Scope: <file>` per changed file that the ticket's `## Scope` does not list, and the PR's to-dos name them; it never refuses for them.

## Changes

- `next` and `start` take a tracked blocker's state from the tracker items (`blockerStates` in `tools/ticket/start-decision.mjs`); only an untracked blocker costs one `gh issue view`, remembered per command.
- `pickNext` and `startRefusal` stay the pure deciders: they get the blocker states as data (`startRefusal`'s `blockers` is now a map number → state).
- A failed App token mint is a `MintRefusal`, marked transient for a request without an answer, a 5xx or no answer from the token worker; a 401, 403, 404 or a broken config is not.
- The reads in `ship`'s wait loops (`readJson`, the check list and the watch in `tools/ticket/checks.mjs`, which the merge wait and the disarm read use too) go through `ghRead`, which turns a transient mint into a failed call; everything else is a refusal as before.
- `scopeReport` in `tools/ticket/scope.mjs` compares the branch's changed files with `## Scope`, with the same parser and glob matching as the overlap check; the ticket's evidence bundle always counts as inside, and a legacy prose Scope is not compared (one line says so).
- `ship` prints the report before it pushes; the PR body's "What you need to do" gains one item naming the files outside the Scope.
- `docs/architecture/ticket-tracker.md` and `docs/architecture/agent-identity.md` describe the blocker states, the Scope report and the transient mint.

## After merge

none

## Risks and deviations

- Scope edited: before `start` it gained `tools/ticket/body.mjs` and `tools/ticket/commands/ship-merge.mjs` (the PR body's parts pass the files outside the Scope through them) and lost `tools/ticket/catch-up.mjs`, which needed no change because its waits read through `readJson` in `tools/ticket/checks.mjs`; after `start` it gained `docs/architecture/agent-identity.md`, which said every failed mint is a refusal.
- Under the `github-labels` tracker (this repo's), the items are the open issues only, so a closed blocker still costs one `gh issue view`; an open one costs none. `github-project` holds closed items too.
- Whether a mint is transient is read from the worker's message text (`request failed (`, `HTTP 5xx`, `no answer within`), as `tools/identity/app-token.mjs` and `sync-token.mjs` word it today; a flag set by the token source would be sturdier but changes `tools/identity/`, outside this Scope.
- The update-branch call of the catch-up inside the merge wait is a write, not a read, so a transient mint there still ends `ship` and cancels auto-merge, as any failed update-branch call does today.
- The Scope report was shown on a real branch in a scratch copy (`with-copy.mjs --git`, with the evidence folder `ship` passes): a commit inside the Scope plus an evidence file prints nothing, one more file outside prints `ship: outside Scope: README.md`, and a prose Scope prints one "not checked" line. That ran the same functions `ship` calls, not a whole `ship`, which needs GitHub.

## Untested until merge

- The first real `ship` that meets a failing token refresh during a wait: the tests inject the failing mint through the actor's token getter, not through the real worker and network.
- The `## What you need to do` item on a live PR: it shows only when a PR changes files outside its Scope.
