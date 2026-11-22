## Summary

You asked that two tickets changing the same files are never worked at the same time. From now on `node tools/ticket.mjs next` and `start` read the `## Scope` of every ticket that is In progress or In review: `next` skips a Ready ticket whose Scope overlaps one of them and says why in one line, and `start` refuses it, naming the ticket in flight, its PR and the overlapping paths. If you really want both at once, `start <N> --allow-overlap "<reason>"` starts it anyway, records the reason as an issue comment, and the PR later reminds you of it.

## Changes

- `next` skips Ready tickets whose Scope overlaps a ticket In progress or In review (one `skip` line each) and refuses when every Ready ticket was skipped; a red main still comes first.
- `start` on a Ready ticket refuses such an overlap before it changes anything, and names each ticket in flight, its PR (or "no PR") and the overlapping paths.
- `start <N> --allow-overlap "<reason>"` (also with `--worktree`) starts anyway, posts the overlap and the reason as an issue comment, and prints them.
- `ship` turns that comment into a line under "What you need to do" on the PR.
- Overlap is decided exactly for the supported path patterns (`*`, `?`, `**`), ignoring case; two entries marked `shared:` never count.
- A ticket whose Scope is still prose counts as touching everything: it starts only while nothing else is in flight, and a warning names the command to rewrite it.
- `AGENTS.md` and `docs/architecture.md` ("Worktrees", "Parallel work") describe the rule, its cost in GitHub calls, and how parallel tickets are picked.

## After merge

none

## Risks and deviations

- A ticket In review that waits for your merge now holds back every ticket overlapping it until you merge it; `--allow-overlap` is the deliberate way around.
- While a ticket with a prose Scope is In progress (on 2026-11-22: #165), every other `start` refuses next to it until it merges or its Scope is rewritten as bullets; Ready tickets with prose (#132, #161, #166, #168) start only while nothing is in flight.
- The rule trusts each ticket's Scope; nothing yet checks that a PR stays inside it (#196).

## Untested until merge

- `next` and `start` against the real issues and pull requests on GitHub; the tests run them against a stub.
