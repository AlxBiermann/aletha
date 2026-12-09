## Summary

After #869 the product's change key left out Delos receipts (`.delos/receipts/`), but Stage 0's key in `tools/` still counted them, so the two keys differed on a branch that commits a receipt. Stage 0's change key now leaves out `.delos/receipts/` too, next to `.aletha/evidence/`, so `ship`, the review record's `changedHash` and `keep-current` stay current when a receipt is written or committed. The rest of `.delos/`, its keys included, still counts. A parity case pins that product and Stage 0 compute the same key on such a branch.

## Changes

- `tools/lib/source-hash.mjs`: `keyedFiles` leaves out every path under `.aletha/evidence/` or `.delos/receipts/` (one list, `UNKEYED_ROOTS`, mirroring the product's list in `packages/core/src/evidence.ts`); `branchFiles`, `changeKey`, `treeKey`, `mergeKeepsKey` and `keep-current` go through it.
- A Stage 0 test: the key is unchanged after `.delos/receipts/1.json` is written and committed, and changes after `.delos/keys/local/a.pub` is written.
- A parity case in `packages/cli/src/evidence/change-key.test.ts`: product and Stage 0 agree before and after a receipt is written, committed or deleted, and both still count a key file under `.delos/`, a file under `.delos/receiptsX/`, and `.delos/receipts` when it is a file or a symlink.
- `tools/review.mjs`: the review covers the same files as its key, so a branch that only adds receipts needs no review, and `ship` compares the same key as `node tools/review.mjs hash`; its messages name both unkeyed roots.
- The architecture doc, the `evidence` feature map and two code comments no longer say Stage 0 lags behind.

## After merge

none

## Risks and deviations

Scope gained seven files: `tools/lib/evidence-bundle.mjs` (protected) now exports its `DELOS_RECEIPTS_ROOT`, so Stage 0 names the prefix once; `tools/review.mjs`, `tools/review.test.mjs` and a comment in `tools/ticket/summary.mjs` (protected), after the review, so the review's files follow the key; `packages/cli/src/evidence/unkeyed-roots.test.ts`, `packages/cli/src/evidence/repo.ts` and `docs/architecture/evidence.md` had comments or sentences saying Stage 0 follows in #871, now updated. `tools/` is protected, so this PR waits for the owner's merge.

## Untested until merge

none
