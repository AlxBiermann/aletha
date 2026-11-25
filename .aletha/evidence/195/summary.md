## Summary

You decided on 2026-11-22 that up to five tickets may be in progress at the same time, each in its own worktree. This PR sets that limit in the repository policy and updates the agent instructions and the architecture document to match. After the merge, `node tools/ticket.mjs start` refuses only a sixth ticket, not a second one.

## Changes

- The policy allows five tickets in progress at once instead of one.
- The agent instructions no longer say "one ticket in progress repo-wide": they name the limit setting in the policy and say that a ticket worked next to others is started with `node tools/ticket.mjs start <N> --worktree`. "One ticket per session" stays.
- The architecture document names the limit of 5 among the auto-merge safeguards and says what parallel work does not yet guard against: until #160 nothing keeps two tickets with overlapping Scope apart, so whoever starts tickets picks ones that change different files; until #157 a PR that fell behind `main` is shipped again by its own session.
- One test of `start` assumed the limit was 1. It now fills the board up to whatever limit the policy sets and checks that `start` refuses the next ticket.

## After merge

none

## Risks and deviations

- The row in the rules table of the agent instructions names the limit only; the hint to use `--worktree` is in the "Working a ticket" paragraph above it. The rules table lists only rules a tool enforces, and no tool forces a second ticket into a worktree.
- With five tickets in flight, two of them can change the same files and conflict at merge time; nothing in the tools prevents that until #160 ships.
- The policy schemas of the gate tools and of the product already accept any positive whole number, so no code changed.

## Untested until merge

none
