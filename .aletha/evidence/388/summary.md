## Summary

The ticket asked for a product command that checks the correction queue `.trellis/corrections.jsonl` the way the gate's Stage 0 check `corrections` does, so that check can later move to the product. `trellis correct check` now prints every problem in Stage 0's exact words, one line per problem with line number and key, and exits 1, or prints `corrections ok: <n> line(s)` and exits 0. A missing queue is red, an empty one green, and the command never writes. This PR does not change the gate yet: #390 wraps the command as a gate built-in and #397 moves the `corrections` row to it.

## Changes

- New command `trellis correct check [--file <path>]` in the existing `correct` group (`packages/cli/src/correct/check.ts`), using the one queue parser of `packages/core/src/correction.ts`; no new line in `program.ts`, no core change.
- Without `--file` it checks the queue at the git repository root, and where git finds no repository the one in the working directory, because a judged tree need not be a repository and Stage 0 needs no git either; a git that cannot run stays a refusal (`correct: cannot run git: …`, exit 1).
- `fixtures/corrections/cases.json` gains the missing-file case, so the shared cases now hold every refusal Stage 0 has; a new test runs every case through Stage 0's check and the command and requires the same verdict and the same lines, and fails if Stage 0 gains a refusal without a case.
- The `correct` driver drives `check` on a valid queue, an invalid one, a missing one, and a missing and a valid one outside a git repository; the feature maps `correct`, `correct-fetch` and `correct-propose` are updated and re-driven (the last two cover the shared `correct/index.ts`).
- `docs/architecture/correction-loop.md` describes the check.

## After merge

none

## Risks and deviations

- The ticket said `--queue <file>`; the command takes `--file <path>` like `correct add`, `collect` and `report`, so the group keeps one option for the queue. I changed the ticket text before `start`.
- The ticket's Scope named `docs/architecture/repo-contracts.md`; its `corrections` row names the Stage 0 check, which stays until #397, and #367 in flight holds that file, so the description went to `docs/architecture/correction-loop.md` instead (changed before `start`). The feature maps `correct-fetch` and `correct-propose` were added to Scope because they cover `correct/index.ts`.
- The command and Stage 0 differ only where the ticket wants it or Stage 0 has no message: the green line (`corrections ok: <n> line(s)` instead of `.trellis/corrections.jsonl ok`), and a queue path that is a directory, which Stage 0's gate shows red with the stack of an `EISDIR` error and the command reports as `correct check: cannot read <file>: <reason>`, exit 1 (same verdict). On every queue file case they print the same lines.

## Untested until merge

- The proofs and tests ran on macOS only; Linux CI (`gate-exec`) has not run them, since Actions runs no jobs until 2026-12-01.
