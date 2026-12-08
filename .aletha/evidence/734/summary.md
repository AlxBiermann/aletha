## Summary

The ticket asked that this repo's own Claude Code and omp sessions record the work tree when they
start, so that the stop hook lets a session that changed nothing stop on a ticket branch (#646).
After merge, a session opened in a ticket's worktree only to read, answer or review is no longer
held by that ticket's red gate; a session that changed any file is gated as before.

## Changes

- New `tools/hooks/start.mjs`: runs `node tools/vendor/aletha.mjs hook start --harness omp` in its
  own checkout with the harness's input unchanged, prints nothing on stdout, and on a missing
  bundle, a failure or a run over 25 s writes one line on stderr; it never blocks a session.
- `.claude/settings.json`: a `SessionStart` hook runs it (timeout 30 s).
- `.omp/hooks/pre/aletha.ts`: the `session_start` and `session_switch` handlers run it with the
  session id (30 s limit) and ignore its result; a subagent session, which omp never stops
  through `session_stop`, records nothing.
- `tools/vendor/aletha.mjs` promoted from `main`: it has `hook start`, the stop rule for an
  untouched session, and #733's `aletha init` wiring of the start hook.
- `AGENTS.md`: the stop-hook rule now applies to a session that changed the work tree, enforced by
  `hook:start` and `hook:stop`; `docs/architecture/self-hosting.md` describes the hook.

## After merge

- Restart open Claude Code and omp sessions in this repo: a session that is already open loaded
  the old hooks and has no start record, so it is gated as before until it ends.

## Risks and deviations

The reworded `AGENTS.md` row is wider than the rule table's first column, so Prettier realigned
every row of the table (padding and the separator row only); a branch that edits another row
(#717) merges with a conflict there.

## Untested until merge

none
