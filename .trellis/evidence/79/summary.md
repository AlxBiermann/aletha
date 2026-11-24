## Summary

The evidence bundle has two readers: Stage 0's `tools/lib/evidence-bundle.mjs` (gate, `coverage`, `ship`) and the product's `parseEvidenceBundle`. Their test cases were written inline in each test file, so a rule added to one could miss the other. This PR moves them into one shared folder of small bundle cases that both test files read, and adds a test that both readers accept every evidence record committed in this repository. No reader changes; it needs your merge because `tools/lib/evidence-bundle.test.mjs` is a protected path.

## Changes

- New `fixtures/evidence/cases/`: 6 valid and 47 invalid bundle folders, each named after the key path or folder entry it breaks (`runs.0.claim--blank`, `P1.txt--missing`), with a README that says how a case is read and named.
- `tools/lib/evidence-bundle.test.mjs` (Stage 0) and the new `packages/cli/src/evidence/bundle-cases.test.ts` (product) run every case: valid ones must be accepted unchanged, invalid ones rejected with a message naming exactly that key path. A case added later is picked up by both without editing a test.
- Cases marked `--core-only` (15: an unknown key, everything inside `artifacts`) are rejected by the product and accepted by Stage 0, the deliberate difference the ticket names. Both tests refuse the mark on a key Stage 0 does read, so a real disagreement cannot hide behind it.
- One real disagreement was found: an `exitCode` of 2^53 passes Stage 0 and fails the product. Its case is listed under `## Skipped` in the README as wrong in Stage 0: the product test runs it as usual, the Stage 0 test asserts that Stage 0 still accepts it, so the fix (ticket #419) must remove the entry.
- The product test also reads every committed record under `.trellis/evidence/` with both readers and fails if none without `changeHash` is left. Measured from a script outside the repo on `main` (8a2c8dd): Stage 0 accepts 137 of 137 records, the product 137 of 137; 52 hold runs without `changeHash`. On this branch the test reads 138 (this ticket's own record too).
- The inline cases left `packages/core/src/evidence.test.ts` and the Stage 0 test; tests that are no single-bundle case stay inline (a bundle of another issue, invalid JSON, a missing bundle, `readSummary`, several problems at once).

## After merge

none

## Risks and deviations

- P3's proof asserts at least 100 passing tests (`Tests +[1-9][0-9]{2,} passed`) instead of the criterion's at least one, since the repository holds 138 records.
- P4 (`pnpm gate --phase static`) is captured last, after the review, as written.
- The product's older corpus test `packages/cli/src/evidence/bundles.test.ts` now overlaps the new tests; it is outside this ticket's Scope and its removal is ticket #422.

## Untested until merge

- The tests ran on macOS only; on the Linux runner they rely on `cpSync`, temp directories and case folder names with `.` and `--`, which plain Ubuntu handles alike.
