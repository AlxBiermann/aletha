## Summary

Record how often Aletha's own ticket work fails checks before merge. Gated stops and red pre-push runs now feed `aletha metrics changes` and `aletha metrics summary` through the ticket's `rounds.jsonl`. Running `pnpm gate` by hand does not add a line.

## Changes

- Pass `--record pre-push` to both halves of the publishing gate. A red static phase records its failing checks; a red exec phase records `test`. The verdict still covers both.
- Admit `rounds.jsonl` beside `usage.jsonl` in Stage 0. Only regular files qualify; the CLI validates their lines.
- After merge, `node tools/ticket.mjs ship` names each tail it discards. It and the printed manual command restore committed telemetry and remove new telemetry only for the merged ticket, leaving unrelated edits in place.
- Promote the CLI for stop and push recording and the two metrics reports (#865, #866, #864, #868). The stop hook already forwards the session input.
- Promote the ESLint plugin as part of the same `pnpm promote`: Solid's `no-derived-create-effect` (#834) and Angular's `no-derived-state-effect` (#801). The repository's ratchet still uses only the `node` and `test` presets.

## After merge

none

## Risks and deviations

- Scope now includes the plugin bundle, its Solid fixture and driver entry, the affected maps and `tools/ticket/worktree.test.mjs` for both printed commands. The pinned `bundleArgs` call did not change.
- Promotion takes all merged source changes since #900, including local tasks and hooks, policy base refs, Delos receipts and new stack checks. If product sources move before merge, have the agent sync, promote, refresh proofs and review, and ship again (#903).
- A failing run after the last evidence commit reaches the bundle only if another ship commits it before merge. A failed test can be a flake.

## Untested until merge

The first real ticket to merge with rounds and appear in this repository's metrics. The tests use temporary repositories.
