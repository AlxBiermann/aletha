## Summary

The ticket asked that `aletha usage record` also count the omp subagent sessions that work a ticket, so their tokens reach the ticket's merged bundle. In this repo the orchestrator in the main checkout runs each ticket as an omp subagent in a linked worktree; that subagent's session file sits in its parent session's subfolder and its header names the main checkout, so it was never found. Now the command also reads omp's session subfolders at any depth and counts a subagent session toward the work tree it ran in, or, when it ran from another work tree of the repository, toward the first work tree its tool calls name. The orchestrator itself stays left out, as decided on #256.

## Changes

- `aletha usage record` reads the `*.jsonl` files at any depth in the subfolders of `~/.omp/agent/sessions/<folder>/`, last written since the branch's creation.
- Each subagent session counts for one work tree at most: the first work tree other than its own `cwd` that its tool calls name, or its `cwd` when no call names another work tree. For a subagent that ran in a linked worktree, the main checkout does not count as named: reading its files (its `AGENTS.md`) is not work there. So a subagent running from the main checkout counts for the ticket worktree it worked in, and a subagent of a ticket session counts for that ticket unless it named another linked worktree first. A path counts as named only when no letter, digit, `.`, `_` or `-` follows it, so `…/worktrees/7` is not named by `…/worktrees/74`.
- Subagents that began before the branch, ran outside the repository's work trees, or named another work tree first are left out; top-level sessions keep the old rule, so the orchestrator in the main checkout is not counted.
- The command's help text and `docs/architecture/usage.md` ("Which sessions", "Limits") describe the new rule; Claude Code's subagent transcripts stay unread, as stated there.

## After merge

none

## Risks and deviations

- To find its tool calls, the command reads a subagent session file in chunks, line by line, until the first call that names another work tree. Only lines holding `"toolCall"` are parsed. On this machine's real session folder, the review measured 162–295 ms.
- After review, the frozen criteria changed openly. Round 1: the Goal's first bullet and P2's claim now require that the subagent names no other work tree, and P3 gained a rejecting case (a subagent of this work tree that named another worktree first counts there, not here). Round 2: the main checkout is not a candidate for a subagent of a linked worktree (Goal's second bullet, P2's claim). `ship` runs with `--criteria-changed`.
- `ship` in this repo gets the new rule only with the next promote of the vendored bundle `tools/vendor/aletha.mjs` (separate ticket), as the ticket says.

## Untested until merge

none
