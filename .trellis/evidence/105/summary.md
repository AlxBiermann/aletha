## Summary

You asked for part 2 of the `tools/ticket.mjs` split: one file per command, and the rules of `start` and `next` as pure functions with tests. `tools/ticket.mjs` keeps its path and only dispatches (74 lines instead of 1738); every command lives in `tools/ticket/commands/`, and the tests sit next to the modules they test. Nothing an agent sees changes: the same output, messages, exit codes and GitHub calls in the same order. The ratchet baseline loses its `tools/ticket.mjs` entry, so the 400-line limit now holds for the ticket tool too.

## Changes

- `tools/ticket.mjs` is the dispatcher only; `lint`, `new`, `next`, `start`, `coverage`, `block`, `migrate-labels` and `ship` (three files: steps 1–5, steps 6–10, shared evidence helpers) each have their own module under `tools/ticket/commands/`, shared helpers are in `tools/ticket/cli.mjs` and `tools/ticket/frozen-criteria.mjs`.
- `startRefusal` (`tools/ticket/start-decision.mjs`) holds every refusal of `start` from the closed issue to the dirty tree, in today's order with today's texts; `start` asks it after each read, so it still reads nothing a refusal makes moot. 18 table tests, one per refusal and per accepted state.
- `pickNext` (`tools/ticket/next-decision.mjs`) decides `next`: main-red first, Ready by priority then number, blockers, overlaps, else the ticket to groom. Its lookups stay lazy, so `next` makes the same calls as before. 6 tests.
- `tools/ticket.test.mjs` (140 tests) is split into `body`, `criteria`, `github`, `plan`, `wait` and per-command test files; the stub-`gh` runs stay together in `tools/ticket/commands/scenarios.test.mjs`. All 464 test names of the ticket tests on `3fc06df` still exist, with unchanged assertions; only imports and three relative paths changed.
- `.trellis/baseline.json`: the `tools/ticket.mjs` `max-lines` entry is gone, nothing else changed.
- `.trellis/corrections.jsonl`: one line, class `decision-fused-with-spawns`, enforced by the two new test files.

## After merge

none

## Risks and deviations

- Worktrees with an older copy are safe: every agent runs `node tools/ticket.mjs` from its own tree, which loads all its modules at start, and `start --worktree` runs the new worktree's own copy; a worktree picks up the new layout with its next merge of `main`. A `ship` that merges `main` mid-run keeps the code it started with until it exits.
- The ticket's week-old idea to read blocker states from tracker items (fewer `gh issue view` calls) changes GitHub calls, so it moved to #421.
- `startRefusal` now builds the tracker's "add it by hand" command text before it knows whether `start` refuses; both trackers build it from the policy without a call.
- Git does not follow `tools/ticket.test.mjs` into `tools/ticket/commands/scenarios.test.mjs` with its default rename threshold (a third of the file stayed there); `git log --follow -M30% -- tools/ticket/commands/scenarios.test.mjs` does.
- `docs/architecture/gate-exec-time.md` still names `tools/ticket.test.mjs` in a measurement note; it is outside this ticket's Scope and filed as #426.
- P6 proves the whole static gate (`pnpm gate --phase static`), captured last, after the review; the test suite runs in the exec gate, not in a proof.

## Untested until merge

- The proofs and the test suite on the Linux runner (no Actions minutes until 2026-12-01); here they ran on macOS, the tests once with a scrubbed environment.
