## Summary

A Delos receipt (`.delos/receipts/<N>.json` and `<N>.bundle.json`, #585) is committed after the run it records and is bound to the branch's change key, so the key must not count it. The product's change key (`changeHash`) and `sourceHash` now leave out every path under `.delos/receipts/`, as they already leave out `.aletha/evidence/`. Everything else under `.delos/`, its keys included, still counts. Stage 0 (`tools/`) follows in #871.

## Changes

- `packages/core/src/evidence.ts` holds the one list of prefixes no key covers (`.aletha/evidence/`, `.delos/receipts/`) and the predicate `isKeyed`, exported from the core entry.
- `aletha evidence run` and `rerun` record a `changeHash` and `sourceHash` that stay the same when a receipt is written or committed; a proof stays current after the receipt commit.
- A file under `.delos/receipts-old/` or `.delos/keys/` still changes both keys and stales the proofs.
- The architecture doc and the `evidence` feature map describe the exclusion and the gap to Stage 0 until #871.

## After merge

none

## Risks and deviations

Until #871 lands, the product's key and Stage 0's key differ on a branch that changes a file under `.delos/receipts/`. No branch of this repository does, so the parity test `packages/cli/src/evidence/change-key.test.ts` stays unchanged and the new cases live in `packages/cli/src/evidence/unkeyed-roots.test.ts`.

Scope gained `packages/core/src/delos-receipt.ts` after the review: the receipt check now reads its folder from the same constant `DELOS_RECEIPTS_ROOT` the key exclusion uses, so `.delos/receipts/` is written once.

## Untested until merge

none
