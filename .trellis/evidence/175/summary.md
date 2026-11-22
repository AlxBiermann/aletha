## Summary

The ticket asked for the product version of the stop gate: a command a coding harness calls when
an agent wants to end its session. `trellis hook stop --harness claude|omp` now runs the gate on
the files a ticket branch changed and keeps the session going while it is red, in the format
Claude Code or omp expects. A loop guard ends the loop when the agent makes no progress or after 8
blocks in a row, and it works even for a harness that does not say whether a stop follows a
continuation. Nothing in this repo uses the command yet: its hooks keep running Stage 0's
`tools/hooks/stop.mjs` until #25 switches them.

## Changes

- New command `trellis hook stop --harness claude|omp [--config <path>] [--base <ref>]`: on a
  ticket branch (`branchPrefix` from `.trellis/policy.json` plus the issue number) it runs
  `gate run --changed` and blocks on red; other branches, a detached HEAD and a
  `.trellis/.cache/blocked-<N>` marker let the session end.
- Claude Code gets `{"decision":"block","reason":…}` or nothing; omp gets `{"block":true,"reason":…}`
  or `{"block":false}`, the format this repo's omp extension already reads.
- Loop guard: the session is released after two continuations whose gate report did not change, or
  after 8 blocks in a row; without `stop_hook_active` a saved state marks the continuation. The
  state lives in `.trellis/.cache/stop-state.json` of each worktree and records the harness's
  session id when it sends one.
- Failures never pass silently and never trap: a missing or invalid policy, a gate that refuses to
  run, no git work tree or an internal error block with the error and pass the same loop guard; a
  state file that cannot be written holds only a fresh stop.
- The block reason shows at most 60 lines of the gate report, then the next step.
- New feature map `hook-stop` with the case table, the harness contracts and their sources, and a
  driver that runs the real command against temp copies of `fixtures/hook/repo`.

## After merge

none

## Risks and deviations

- The ticket's loop guard needed `stop_hook_active`; I tightened the ticket before `start` so the
  guard also works without it (Cursor runs Claude Code's hooks without that field), and so the
  saved state records the session id.
- An internal error is blocked like a red report: the agent sees it on the fresh stop and on one
  continuation, and the second continuation with the same error is released.
- When the state file cannot be written, only a stop the harness marks as fresh is blocked; any
  other stop ends with a note on stderr, even on a red gate, because nothing could count the blocks.
- `trellis/map-drift` only sees committed changes, so the stop gate flags map drift after the commit;
  push and CI run the full gate and catch it there.
- A harness timeout shorter than the gate budget (120 s by default) plus about 30 s lets a red gate
  pass; the feature map names the timeout for each adapter.

## Untested until merge

A live Claude Code or omp session ending on this command: this repo's `.claude/settings.json` and
`.omp/hooks/pre/trellis.ts` still call Stage 0's `tools/hooks/stop.mjs` until #25.
