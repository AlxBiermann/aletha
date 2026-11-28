## Summary

The ticket asked for three clean-ups in Stage 0's proof tooling. Proofs and the review record are now judged by the change key alone: the older content key of #155 is no longer computed or accepted. A branch that adds a git submodule keeps its proofs current across a merge of `main`, so `ship` no longer asks for a needless re-review. The off-branch messages read `not on a ticket branch (bot/<N>-…)` under any branch prefix, as the product's do. `tools/**` and `.github/workflows/gate.yml` are protected, so this PR waits for your merge.

## Changes

- `tools/lib/change-key.mjs`, `tools/evidence.mjs`, `tools/review.mjs`, `tools/gate/checks/evidence.mjs` and `ship` compare a record's `changeHash` or `changedHash` with the change key only; `branchKeys`, `keyCurrent`, `judgeKnowsChangeKey` and `branchHash` are gone. A record holding the content key is stale and `evidence.mjs rerun` rewrites it with the reason `the branch's change differs`, the same reason the product gives.
- The record format does not change: all 225 committed `evidence.json` and 208 `review.json` files are still accepted by Stage 0's and the product's readers (proof P10).
- The working-tree side of a submodule (`160000` and its commit: the checked-out one, else the index's gitlink) is keyed the same way in Stage 0 and in the product (`packages/cli/src/evidence/change-key.ts`), so the key and `ship`'s trial merge agree (#430). The shared case no longer needs its `trialMerge: false` exception, and a new case covers a checked-out submodule.
- Four Stage 0 messages say `not on a ticket branch (<prefix><N>-…)`; the coverage and evidence re-run steps in `.github/workflows/gate.yml` match the new lines.
- `docs/architecture/evidence.md`, `review.md`, `gate-runner.md`, `owner-summary.md` and the `evidence` feature map describe one key and the submodule side.

## After merge

- Promote the product so the vendored bundle gets the submodule side: `pnpm promote`, in its own promote PR (the bundle `tools/vendor/aletha.mjs` still keys a submodule as absent until then; it matters only for a branch that adds or moves a submodule).

## Risks and deviations

- The ticket text said `branchKeys` returns only the change key. Instead `branchKeys` and `keyCurrent` are removed and every caller takes `changeKey(root, { files })` and compares with `===`, because a wrapper around one value adds nothing. `validateReview`, `prReview`, `checkRuns` and Stage 0's `rewriteReason` take `current` instead of `keys`, as the product's `rewriteReason` already did.
- Item 2's cause was not what the ticket said: `git diff --name-only` does list the gitlink; the working-tree side was the part that differed. The ticket text was corrected before `start`.
- P2's frozen grep pattern contained `other key`, which also matches unrelated comments in `tools/`; it was narrowed to `the other key` (the old `rerun` reason) and shipped with `--criteria-changed`. `tools/lib/evidence-bundle.mjs` (one comment naming `branchKeys`) was added to the Scope.
- Any branch whose record still holds the content key goes stale on its next gate run. On 2026-11-28 no ticket branch is open besides this one; PR #34 (`docs/hub-plan`) is no ticket branch, has no record, and the `evidence` and `review` rows skip it.
- The product's `sourceHash` (`packages/cli/src/evidence/repo.ts`) still leaves submodules out, while Stage 0's counts them; no check compares `sourceHash`, so nothing changes, but the two values differ in a repository with a submodule.

## Untested until merge

- The new `line='…'` patterns in `gate.yml` are tested by reading the file in the unit tests; only a real Actions run on a PR from a branch that is not a ticket branch shows the steps accept the new last lines.
- P9 (a real submodule from a local bare repository) and the inherited-`GIT_DIR` test have run on macOS only; CI's `rerun --check` and test run are their first Linux runs.
