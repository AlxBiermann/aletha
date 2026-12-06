## Summary

The ticket asked that `node tools/ticket.mjs ship` record the token usage of the work tree's sessions right before it commits the evidence folder, so the usage since each session's last stop reaches the merged bundle. `ship` now runs the vendored `usage record --allow-none` just before the `chore(evidence): #<N>` commit, and the line it writes to `.aletha/evidence/<N>/usage.jsonl` lands in that commit. When the command fails or finds nothing, `ship` prints a `ship: usage: …` warning and carries on: a missing usage line never blocks a merge.

## Changes

- `ship` runs `node tools/vendor/aletha.mjs usage record --allow-none` through `runBundle` right before the evidence commit (`tools/ticket/commands/ship-evidence.mjs`).
- A recorded usage line on its own is enough for `ship` to make the `chore(evidence): #<N>` commit, and that line is in the commit.
- The command may take 30 s; each stderr line, or with empty stderr the timeout or exit code, or a missing bundle, is printed as `ship: usage: <line>`, and `ship` goes on whatever the exit code.
- `tools/lib/bundle-callers.test.mjs` admits `usage record` as an allowed subcommand of the vendored CLI and lists the new caller.
- A scenario test drives `ship` twice against a stub bundle: a failing `usage record` warns and `ship` goes on, and a recorded line makes a new evidence commit that holds it.
- `docs/architecture/usage.md` describes how `ship` runs the command.

## After merge

- Optional check: on the merged PR's **Commits** tab, open the last `chore(evidence): #656` commit and confirm it changes `.aletha/evidence/656/usage.jsonl`, the usage `ship` recorded just before that commit.

## Risks and deviations

- `tools/lib/bundle-callers.test.mjs` is outside the Scope, but it had to change: it pins every caller of the vendored bundle and the subcommands they may use, so `usage record` had to be added to `ALLOWED` and to the caller list. `usage record` reads the policy JSON and the harnesses' session files and loads no code from the tree it runs in.
- Subagent sessions are still not found by `usage record`. Their omp session files sit in the parent's session folder and name the main checkout as `cwd`, so their usage does not reach the bundle (#657).
- `docs/architecture/promote.md` is outside the Scope too: its allow-list of the vendored CLI's subcommands was already incomplete (no `evidence run`, `evidence rerun`, `evidence summary`, `hook edit`, `gate publish`), so it now matches `ALLOWED` in `tools/lib/bundle-callers.test.mjs`, `usage record` included.

## Untested until merge

- The first real `ship` with a ticket session in a linked worktree: the tests use a stub bundle for `usage record`, so the real session lookup inside `ship` runs for the first time on this ticket's own `ship`.
