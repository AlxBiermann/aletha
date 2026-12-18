## Summary

Record how often Aletha's own ticket work fails checks before merge. Gated stops and red pre-push runs now feed `aletha metrics changes` and `aletha metrics summary` through the ticket's `rounds.jsonl`. Running `pnpm gate` by hand does not add a line.

## Changes

- Pass `--record pre-push` to both halves of the publishing gate. A red static phase records its failing checks; a red exec phase records `test`. The verdict still covers both.
- Admit `rounds.jsonl` beside `usage.jsonl` in Stage 0. Only regular files qualify; the CLI validates their lines.
- After merge, `node tools/ticket.mjs ship` names each tail it discards. It and the printed manual command restore committed telemetry and remove new telemetry only for the merged ticket, leaving unrelated edits in place.
- Promote the CLI for push recording and the two metrics reports (#866, #864, #868). The previous bundle (#900) already recorded gated stops (#865).
- Refuse links and nonregular files when appending rounds at a stop or before a push. A failed append leaves the gate verdict unchanged.
- Promote the ESLint plugin as part of the same `pnpm promote`: Solid's `no-derived-create-effect` (#834) and Angular's `no-derived-state-effect` (#801). The repository's ratchet still uses only the `node` and `test` presets.

## After merge

none

## Risks and deviations

- CI checks this PR with the previous Stage 0 reader on `main`, which rejects `rounds.jsonl`. For this transition only, I preserved #870's untracked rounds in a private, SHA-256-verified archive outside the checkout. `usage.jsonl` remains in the bundle. This PR's rounds will not appear in the metrics.
- Scope now includes the plugin bundle, its Solid fixture and driver entry, the affected maps and the printed command tests. Review also exposed an unsafe append through links, so the two CLI recorders now share a guarded writer.
- Promotion takes all merged sources since #900, including local tasks and hooks, policy base refs, Delos receipts, multi-stack init (#1000), hook refactoring (#1017) and the Vue verification guide (#832). If product sources move before merge, have the agent sync, promote, refresh proofs and review, and ship again (#903).
- A failing run after the last evidence commit reaches the bundle only if another ship commits it before merge. A failed test can be a flake.

## Untested until merge

The first real ticket to merge with rounds and appear in this repository's metrics. The tests use temporary repositories.
