## Summary

The ticket asked for the stop gate's Cursor and Codex versions. `trellis hook stop` now also
takes `--harness cursor` and `--harness codex`: on a ticket branch with a red gate, Cursor gets the
gate report as a follow-up message and Codex gets it as a continuation prompt, so the agent keeps
working. When the user stops a Cursor agent, the hook lets it stop at once without running the
gate and forgets the loop it was counting. Both contracts were checked against today's official
documentation (Cursor 3.31.15, Codex
`rust-v0.171.0`). Nothing in this repo calls the command yet.

## Changes

- New `--harness cursor`: reads Cursor's `stop` input (`loop_count`, `conversation_id`,
  `status`), blocks with `{"followup_message": …}` and allows with `{}`.
- Cursor's `loop_count` tells the loop guard which stops are continuations: a stop with
  `loop_count` 0 starts counting again. If Cursor resets it for each user message (its docs do not
  say), that closes the gap where an interrupted turn let the next turn's first red stop pass.
- A Cursor stop with `status: "aborted"` (the user pressed stop) is allowed without running the
  gate and removes the saved loop-guard state, so the next turn's first red stop is blocked either
  way. Only that exact status skips the gate; `status: "error"` is gated like a normal end.
- New `--harness codex`: reads Codex's `stop_hook_active` and `session_id`, blocks with
  `{"decision":"block","reason":…}` and allows with `{}` (Codex requires JSON on every exit 0).
- The usage error for a missing or unknown `--harness` now names all four harnesses.
- The `hook-stop` feature map has a section for each of the two harnesses: how to install it, the
  documented facts with their sources, and the Gotchas. Among the Gotchas: install the Cursor hook
  in one file only, because Cursor also runs `.claude/settings.json`. The driver now also runs both
  harnesses against the documented inputs.

## After merge

none

## Risks and deviations

- Cursor's docs count `loop_count` "for this conversation" and do not say whether a new user
  message resets it. If it does not, a later turn's first stop is treated as a continuation; an
  abort clears the state, so only a turn that ends in the middle of a loop some other way (a crash,
  Cursor's own loop limit) can still let the next turn's first red stop pass. The feature map says
  so.
- Before `start` I added two decisions to the ticket: `conversation_id` is Cursor's session id, and
  `status: "error"` is gated. Whether Cursor acts on a follow-up message after an error is not
  documented. Clearing the state on an abort came out of the review.
- The recommended Cursor install sets `"loop_limit": null`. Otherwise Cursor's default of 5
  follow-ups would end a loop that is still making progress; the loop guard then ends every loop
  itself.
- I corrected the ticket before `start`: the sentence that only the 8-block cap ends a loop under
  Cursor running Claude Code hooks was wrong, because the no-progress release applies there too.

## Untested until merge

A real Cursor or Codex agent ending on this command: no harness runs in CI. A live Cursor session
should also show whether `loop_count` goes back to 0 on a new user message. This repo's own hooks
keep calling Stage 0's `tools/hooks/stop.mjs` until #25.
