## Summary

The ticket asked that `node tools/evidence.mjs` keep this repository's proof rules and hand the rest to the vendored product. It still does: same command, same arguments, same lines and exit codes. Its own rules run first, then `run`, `rerun`, `rerun --refresh` and `summary` run `tools/vendor/aletha.mjs` from the same checkout. `rerun --check`, the step `gate-exec` runs, stays as on `main`: the product's version also fails stale records and names `aletha evidence rerun`; #403 decides that. A measurement on 2026-12-02 found the same record bytes and output from both tools.

## Changes

- `tools/evidence.mjs run`, `rerun`, `rerun --refresh` and `summary` run the vendored product after the old checks (repeated-flag usage error, proof-command rule, `--expect-output` warning, stored-run refusal); output and exit code pass through.
- `rerun --check` is unchanged: on a stale record whose runs pass it still exits 0 and ends with the count line `gate.yml` asserts (proof P6, new test).
- New `tools/lib/evidence-handover.mjs` fails closed, exit 1 ending in `restore it: git checkout origin/main -- tools/vendor/aletha.mjs`, when the bundle is missing, exits with a code other than 0 or 1, crashes (exit 1 with nothing on stdout), or leaves a record that does not hold what it reported: no new run, a transcript not written anew, a lost run or record, a stale run, or a verdict that is not its exit code's. The product's own refusals pass as they are.
- Deleted what only the old capture used: the run writer, the rewrite rule, the summary renderer (`tools/evidence.mjs`), `commitRuns` (`tools/lib/evidence-write.mjs`), `sortRuns`/`proofNumber` (`tools/lib/evidence-bundle.mjs`), `sourceHash` (`tools/lib/source-hash.mjs`), with their tests.
- `bundle-callers.test.mjs` adds `evidence run`, `evidence rerun` and `evidence summary` to the vendored CLI's allowed callers.
- The product tests that compared against the deleted code now compare `tools/evidence.mjs` with the product: `rerun-cases.test.ts` (through a shim bundle) and `rewrite.test.ts` (product rule only); the `evidence` feature map and driver and `docs/architecture/evidence.md` say so.

## After merge

none

## Risks and deviations

- Scope grew after `start`. Two files were agreed with the orchestrator: `tools/lib/evidence-bundle.mjs` (two unused writer helpers removed; no reader rule changed) and `.agents/skills/verify-aletha/drivers/evidence.mjs` (it compared the product's `sourceHash` with the deleted Stage 0 one). Two more were added: `tools/lib/evidence-handover.mjs` (the checks, moved out so `tools/evidence.mjs` stays under 400 lines) and `tools/ticket/commands/scenarios.test.mjs` (its scratch repos now carry the real vendored bundle). The shared reader cases (`fixtures/evidence/cases/`) and the `rerun --check` tests are unchanged and green.
- Who checks the keys now: the product's `changeHash` against this repo's change key is checked by the `evidence` driver (`expectStage0Keys`), `packages/cli/src/evidence/change-key.test.ts` and the gate's `evidence` row. The product's `sourceHash` is only format-checked by both readers (`SOURCE_HASH` in `tools/lib/evidence-bundle.mjs`); no Stage 0 code compares it any more, and none did before (`docs/architecture/evidence.md`, "compared by no Stage 0 check").
- After `rerun`, a run that another `run` replaced while the proofs ran (#542), or whose rewrite the product reports as dropped, is not judged. In either case the product's exit 1 is accepted even when no run it answers for fails.
- Known and untouched: record 2 (`.aletha/evidence/2/evidence.json`) stores its runs as P2 to P5, then P1, so neither writer reproduces it byte for byte. Only a branch's own record is ever written, so it stays as it is.
- Proofs P1, P2, P3, P6 and P8 were first captured with `main`'s tool, then re-run by the new one. The rerun rewrote only `evidence.json` (the keys); every transcript stayed byte-identical.

## Untested until merge

none
