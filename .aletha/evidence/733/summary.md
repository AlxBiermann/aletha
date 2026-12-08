## Summary

`aletha init` now wires the session-start hook (`aletha hook start`, #731) next to the stop hook
for the two harnesses that have a start event, so a repository set up by `init` records the work
tree each session starts on; #732 lets the stop hook use that record. Claude Code's
`.claude/settings.json` gets a `SessionStart` entry and the omp module `.omp/hooks/pre/aletha.ts`
gets `session_start` and `session_switch` handlers. Cursor and Codex are unchanged.

## Changes

- Claude Code: `.claude/settings.json` gets one `SessionStart` group without a matcher (every
  source: startup, resume, clear, compact, fork) running `<cli> hook start --harness claude` with a
  30 s timeout, merged by the stop entry's rules: an entry already there stays byte for byte, an
  older command line is replaced, every other key and hook stays, and a `SessionStart` that is no
  list is refused.
- omp: the module runs `<cli> hook start --harness omp` on `session_start` and `session_switch` with
  the session id on stdin and a 30 s limit, and ignores the result, so a broken start hook never
  holds a session up.
- On a JavaScript root, the files `init` writes are byte-identical to before except for these new
  entries, and a second `init` run reports every file as `kept`.
- The omp module's text moved to `packages/core/src/init-hooks-omp.ts`, a file the ticket's Scope
  did not list (added to it): with the new handlers, `init-hooks.ts` would have gone over the
  400-line limit.

- The `init` feature driver (`.agents/skills/verify-aletha/drivers/init.mjs`, added to the
  ticket's Scope after review) now checks the start hook in Claude Code's file and the omp module,
  with and without an edit hook.
## After merge

none

## Risks and deviations

- A session that omp creates with `/branch` or a fork from an earlier message emits
  `session_branch`, which the ticket leaves out: such a session has no start record and its stop
  is judged as before (by branch).
- A new session id gets its own record, made from the tree as that session finds it: after
  Claude Code's fork or omp's `/new`, `/fork` or a resume of another session, changes the earlier
  session left behind count as already there. Only the operator can start those, not the agent.

## Untested until merge

- No live Claude Code or omp session runs in the tests: that Claude Code runs the `SessionStart`
  command and omp loads the module and calls the handlers rests on Claude Code's hooks page and
  omp 19.4.8's docs and bundle, both read on 2026-12-08. This repository's own hook files get the
  start hook in #734.
