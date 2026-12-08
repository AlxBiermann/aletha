## Summary

The ticket asked that `aletha usage record` also count the omp subagent sessions that work a ticket, so their tokens reach the ticket's merged bundle. In this repo the orchestrator in the main checkout runs each ticket as an omp subagent in a linked worktree; that subagent's session file sits in its parent session's subfolder and its header names the main checkout, so it was never found. Now the command also reads omp's session subfolders at any depth and counts a subagent session toward the work tree it ran in, or, when it ran from another work tree of the repository, toward the first work tree its tool calls name. The orchestrator itself stays left out, as decided on #256.

## Changes

- `aletha usage record` reads the `*.jsonl` files at any depth in the subfolders of `~/.omp/agent/sessions/<folder>/`, last written since the branch's creation.
- A subagent session whose header `cwd` is the work tree counts, at any depth below its top-level session.
- A subagent session whose `cwd` is another work tree of the repository (`git worktree list`) counts when the first of its tool calls that names a work tree other than its `cwd` names this one; a path counts as named only when no letter, digit, `.`, `_` or `-` follows it, so `…/worktrees/7` is not named by `…/worktrees/74`.
- Subagents that began before the branch, ran outside the repository's work trees, or named another work tree first are left out; top-level sessions keep the old rule, so the orchestrator in the main checkout is not counted.
- The command's help text and `docs/architecture/usage.md` ("Which sessions", "Limits") describe the new rule; Claude Code's subagent transcripts stay unread, as stated there.

## After merge

none

## Risks and deviations

- A subagent that runs from the main checkout reads its whole session file to find its tool calls (only lines holding `"toolCall"` are parsed); `usage record` took about 0.6 s on this machine's real session folder.
- `ship` in this repo gets the new rule only with the next promote of the vendored bundle `tools/vendor/aletha.mjs` (separate ticket), as the ticket says.

## Untested until merge

none
