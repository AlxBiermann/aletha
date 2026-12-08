## Summary

`ship` let a PR merge by itself whenever it stayed inside `agentPaths`, whoever wrote the ticket.
An agent steered by a stranger's ticket could so change `packages/` (the published product) with
only the second agent's review in between. Now `ship` sends the PR of a ticket whose author is not
trusted to you, whatever it touches, and ends with `awaiting human merge`. Trusted is the same set
`next` and `start` use since #735: you (`codeOwner`) and the agent App. Tickets you or the App
wrote ship as before (decision on #742: option A).

## Changes

- `shipPlan` (`tools/ticket/plan.mjs`) takes the ticket's author; an untrusted one takes the human
  path with the reason `#<N> was written by @<login>, not by the code owner: a human merges`, put
  before any protected hits. A missing author counts as untrusted.
- `ship` (`tools/ticket/commands/ship-merge.mjs`) judges the author of the issue it already reads
  with `trustedAuthor` over `overlapAuthors`, the check `next` and `start` use.
- Without protected hits the PR's merge to-do names that reason, for example "Merge by hand …:
  #9 was written by @stranger, not by the code owner: a human merges."
- `docs/architecture/protected-paths.md` says that paths are not the only reason for a human merge.

## After merge

none

## Risks and deviations

- With protected hits too, `ship` prints the author line first, but the PR's merge to-do stays the
  code-owner one with the file list (that PR waits for you anyway); the author shows in `ship`'s
  output, not in the to-do.
- Scope: `tools/ticket/commands/ship.mjs` was dropped from the issue's Scope, since `ship` already
  fetched the issue with its author there and the file did not need to change.

## Untested until merge

- The author check inside a real `ship` run: the tests cover `shipPlan` with the authors as
  `gh issue view --json author` reports them (owner, the App as `app/<slug>` with `is_bot`, another
  bot, the App's name without the bot flag, none); the command scenarios run with the owner as
  author and ship as before.
