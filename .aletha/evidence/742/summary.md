## Summary

`ship` let a PR merge by itself whenever it stayed inside `agentPaths`, whoever wrote the ticket.
An agent steered by a stranger's ticket could so change `packages/` (the published product) with
only the second agent's review in between. Now `ship` sends the PR of a ticket whose author is not
trusted to you, whatever it touches, and ends with `awaiting human merge`. Trusted is the same set
`next` and `start` use since #735: you (`codeOwner`) and the agent App. Tickets you or the App
wrote ship as before (decision on #742: option A).

## Changes

- `shipPlan` (`tools/ticket/plan.mjs`) needs the ticket's author on every plan that is not a
  refusal; an untrusted one takes the human path with the reason
  `#<N> was written by @<login>, not by the code owner: a human merges`, put before any protected
  hits; the plan also carries that line as `author`. A missing author counts as untrusted.
- `ship` (`tools/ticket/commands/ship-merge.mjs`) judges the author of the issue it already reads
  with `ticketAuthor` (`tools/ticket/github.mjs`, next to `trustedAuthor`): `trustedAuthor` over
  `overlapAuthors`, the check `next` and `start` use. It reads the ambient login at most once per
  ship, for this and the `--allow-overlap` to-do.
- The PR's to-dos name the author: in "Merge by hand …" without protected hits, for example
  "#9 was written by @stranger, not by the code owner: a human merges.", and as its own to-do
  before the file list with them (`tools/ticket/summary.mjs`).
- The line `ship` prints when it cancels auto-merge for such a ticket says "a human merges" once.
- `docs/architecture/protected-paths.md` says that paths are not the only reason for a human merge,
  and that the rule runs only in `ship`.

## After merge

none

## Risks and deviations

- Only `ship` checks the author. CI's `protected-paths` check still passes a stranger's PR that
  touches no protected file, so auto-merge enabled on it by anything other than `ship` would merge
  it; #789 makes the check withhold approval for such a ticket.
- Scope: `tools/ticket/github.mjs` (`ticketAuthor`), `tools/ticket/summary.mjs` and
  `tools/ticket/summary.test.mjs` (the to-do with protected hits) were added to the issue's Scope;
  `tools/ticket/commands/ship.mjs` was dropped, since `ship` already fetched the issue with its
  author there and the file did not need to change.

## Untested until merge

- The author check inside a real `ship` run: the tests cover `ticketAuthor` and `shipPlan` with
  the authors as `gh issue view --json author` reports them (owner, the App as `app/<slug>` with
  `is_bot`, another bot, the App's name without the bot flag, the ambient login under the shared
  identity, none); the command scenarios run with the owner as author and ship as before.
