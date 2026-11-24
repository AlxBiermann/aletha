## Summary

Asked: the product stop hook (`trellis hook stop`) should give a red session three rounds by default, tell the agent in its last block to stop fixing and hand over to a human, and never let a red session end without that message. Now a session on a red ticket branch gets `stop.rounds` blocks in a row (default 3, at most 8); the last one, or an earlier one whose report repeats, ends with the hand-over step, and only the stop after it goes through. This repo's own stop hook does not change yet: the promote ticket (#346) brings the new guard into `tools/vendor/` and sets this repo's `stop.handoff`.

## Changes

- `.trellis/gate.json` accepts `stop.rounds` (a whole number from 1 to 8, default 3) and `stop.handoff` (one line with the placeholders `{issue}` and `{rounds}`); every other value or placeholder is refused with the key path, like `stop.next`.
- The loop guard (`packages/core/src/stop-guard.ts`) releases a red session only after its hand-over round: the block that reaches `stop.rounds`, or an earlier one whose report equals the last (no progress). With the default: block, block, hand-over block, release; it used to be block, block, silent release (same report) or 8 blocks (changing report).
- The hand-over block's reason ends with `stop.handoff` (numbers filled in literally, never run) or the default ``Round {rounds} and the gate is still red: stop fixing. Hand over to a human: …``; a policy problem or other failure without a ticket number keeps its next step and appends `Last round: the next stop is let through.`
- The saved state gains `handoff`; a state file written by the old guard (no `handoff`) reads as `false`, so it gets the hand-over block, never a silent release and never an endless loop.
- A state file that cannot be written keeps today's rule (only a fresh stop is held): the only release without a hand-over round, as the feature map now says.
- The `stop` schema and its readers (`stopNext`, new `stopRounds`, `stopHandoff`) moved from `gate-config.ts` to `stop-guard.ts`, so `gate-config.ts` stays under the 400-line limit; `STOP_BLOCK_CAP` is gone (`DEFAULT_STOP_ROUNDS`, `MAX_STOP_ROUNDS`).
- Feature maps `hook-stop` and `gate-run`, the `hook-stop` driver and a new fixture config `fixtures/hook/repo/handoff.json` drive the new sequences under Claude Code, omp, Cursor and Codex.

## After merge

none

## Risks and deviations

- `{rounds}` is filled with the number of the round that hands over (the blocks in a row, this one included), not with the configured `stop.rounds`: when a repeated report triggers the hand-over early (round 2 of 5), the text says `Round 2`, which is what happened.
- A config with an empty `stop` object (`"stop": {}`) is now accepted, since all three keys are optional; before, `stop.next` was required.
- Harness caps: with `stop.rounds` 8 the eighth block is the hand-over round and Claude Code honours it as its eighth continuation, so it reaches the agent. A harness that cuts earlier (a lower `CLAUDE_CODE_STOP_HOOK_BLOCK_CAP`, Cursor's default `loop_limit` 5 with `stop.rounds` 6 to 8) ends the turn red without the hand-over text; the next fresh stop restarts the count.
- Merged with #246 (now on `main`) by hand: in the harness-cap Gotcha of `features/hook-stop.md` the branch keeps #246's sentence about this repo's omp extension and this ticket's text about `stop.rounds`. This repo's stop hook still runs the vendored bundle with the old guard (8 blocks, silent release) until #346 re-promotes it: this ticket's hook and guard sources (`packages/core/src/stop-guard.ts`, `gate-config.ts`, `packages/cli/src/hook/stop.ts`, `reason.ts`) differ from `tools/vendor/trellis.mjs` until then.

## Untested until merge

- No live Claude Code, omp, Cursor or Codex session ran the new rounds: the driver feeds each harness's documented stop input to the CLI from sources.
