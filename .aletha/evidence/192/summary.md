## Summary

The ticket asked the product's evidence commands to key a proof to the branch's own change, as Stage 0 does since #263, instead of to the whole tree. Now `trellis evidence run` and `rerun` record `changeHash` as the change key, the same string Stage 0's `changeKey` computes on the same checkout, and `trellis evidence rerun --check` reports a run stale only when that key differs or is missing. A merge of `main` that changes other files, or parts of the branch's files more than 3 lines from its hunks, no longer makes every product proof stale.

## Changes

- New pure module `packages/core/src/change-key.ts`: hunk text, file entries and the key itself, with sha256 and git's answers handed in, so core stays free of Node builtins.
- New `packages/cli/src/evidence/change-key.ts`: the git calls with the same pinned options as `tools/lib/change-key.mjs`.
- `evidence run` and `rerun` write `changeHash` next to `sourceHash`; `rerun --check` prints `stale: <id>, recorded without changeHash` or `stale: <id>, the branch's own change differs …`, judged before any proof runs.
- Without `refs/remotes/origin/main`, `run`, `rerun` and `rerun --check` are refused before any proof runs, with `fetch it: git fetch origin main`.
- 20 shared cases in `packages/cli/src/evidence/change-key.test.ts` build small git histories and assert that Stage 0 and the product return the same key before and after, and the same current or stale verdict (Stage 0's trial merge included; for a branch that adds a submodule gitlink, Stage 0's trial merge predicts stale although both keys stay equal, a Stage 0 quirk the case records).
- The `evidence` drive merges `main` twice (far from the branch's hunk: still current; next to it: stale) and compares every run's `changeHash` with Stage 0's key; its Stage 0 rewrite step now uses `rerun --refresh`.
- `.trellis/baseline.json` loses the complexity entry of `packages/cli/src/evidence/index.ts` (the function was split); feature map and `docs/architecture/evidence.md` describe the product's key.

## After merge

none

## Risks and deviations

- The product computes no content key of #155: a record that still holds one is stale for `trellis evidence rerun --check`, while Stage 0 accepts it until #269. Only the branch's own record is ever judged, so merged records are unaffected.
- Corpus check, read-only in a scratch clone of `main` (no pull refs fetched): for the 90 committed records whose runs carry `changeHash`, rebuilt from the squash commit that last wrote them (its tree, `origin/main` at its parent), the product's key equals Stage 0's in 90 of 90. The 61 records written after #263 hold exactly that key; the 28 written before hold the content key; one (#195, before #263) holds neither.
- Scope gained `docs/architecture/evidence.md` before `start` and `.trellis/baseline.json` after it (the ratchet requires lowering the baseline).
- `rerun` still rewrites every run; rewriting only on a reason and `--refresh` are #399.

## Untested until merge

- The tests and the drive ran on macOS only; Linux CI (`gate-exec`) runs them first after 2026-12-01.
