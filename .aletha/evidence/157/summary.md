## Summary

When several agent PRs wait for auto-merge at once, each merge leaves the others behind `main`, and until now the waiting `ship` gave up and the agent had to merge `main`, re-run every proof and push again, which could repeat without end (PR #202 on 2026-11-22). Now `ship` updates its own PR on GitHub (the same as the "Update branch" button) and keeps waiting, as long as `main` changed none of the files the PR changes. If `main` did change one of them, `ship` merges `main` locally without pushing, re-runs the proofs and stops, because the review must be done again first.

## Changes

- While an armed PR waits and GitHub reports it behind `main`, `ship` checks locally whether `main` touched any file of the PR; if not, it updates the PR on GitHub, prints `ship: main moved; updated PR #<n> to <sha7> (<k>/3)`, waits for the new checks and keeps auto-merge armed.
- If `main` touched a file of the PR, `ship` cancels auto-merge, merges `main` locally (a conflict is undone and named), re-runs the proofs and stops without pushing, naming the files and the re-review round.
- At most 3 updates per `ship`; after that it stops with auto-merge still armed and the ticket In review, so the PR still merges by itself once it is up to date and green.
- A refused update (someone pushed to the branch, or a missing permission) stops with GitHub's message and the next step.
- A later `ship` first takes over what GitHub changed on the branch, so it never pushes an old state or merges `main` twice.
- PRs that wait for you are not touched: `ship` still returns after the checks, and you use "Update branch" yourself.

## After merge

none

## Risks and deviations

- At the update limit auto-merge stays armed instead of being cancelled: the PR can only merge after a later push makes it up to date, and that push re-runs every required check, so nothing merges unchecked; but it may merge while no agent session watches, and the next `ship` then only finishes the bookkeeping.
- Each new PR state gets the existing time limits again, so one `ship` can wait for up to four rounds of CI.
- A failed `gh pr checks` call on the new state still counts as a failed check (#190, not fixed here).
- The tests of the existing `tools/ticket.test.mjs` were left alone (another ticket holds that file); the new tests live in `tools/ticket/wait.test.mjs` and `tools/ticket/catch-up.test.mjs`.

## Untested until merge

- The live update call as the App, GitHub's new PR state, auto-merge staying armed across it, and the new approval by the `protected-paths` job: the first catch-up on a real PR shows them.
- Whether an update that brings in a workflow change from `main` needs the App's Workflows permission (undocumented; the App has it since 2026-11-21).
- Whether the ruleset setting that asks for an extra approval of changes not made by the PR's author treats GitHub's update merge as such a change.
