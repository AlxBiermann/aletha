## Summary

The ticket asked the product's `trellis evidence rerun` to keep or rewrite each stored proof by the same rule as Stage 0's `node tools/evidence.mjs rerun`, and to gain `--refresh`. Now a rerun on a branch whose change did not move keeps every run untouched, transcript and `evidence.json` included, even when a proof prints something new each time (a date, a duration). A run is rewritten only for a named reason, and each line says which: `(transcript kept)` or `(transcript rewritten: <reason>)`. `tools/evidence.mjs` itself is unchanged.

## Changes

- `trellis evidence rerun` rewrites a run only when it is `--refresh`, it has no `changeHash`, its `changeHash` is not the branch's change key now, its exit code changed, or its `--expect-output` verdict flipped; otherwise the run and its transcript are not touched, and `evidence.json` is written only when a run was rewritten.
- The rule is a pure function, `rewriteReason` in `packages/cli/src/evidence/rewrite.ts`; its tests compare it with Stage 0's `rewriteReason` on 14 inputs.
- `trellis evidence rerun --refresh` rewrites every run; `--check` together with `--refresh` is refused with Stage 0's message before any proof runs.
- New shared cases (`packages/cli/src/evidence/rerun-cases.test.ts`) build a small git history and a record per case, run Stage 0 in one copy and the product in another, and require the same lines, exit code and set of written record files (a file counts as written when its bytes or mtime changed), and the same bytes of `evidence.json` and of every transcript whose proof prints the same on each run.
- The `evidence` feature map, its driver and `docs/architecture/evidence.md` describe the new behaviour; the driver now also checks a kept rerun after a far merge of `main`, a rewrite after a near one, `--refresh` and the refusal.

## After merge

none

## Risks and deviations

- One reason differs on purpose: a run that still holds the old content key of #155 is rewritten by both, but the product names it `the branch's change differs` where Stage 0 says `recorded with the other key`, because the product computes only the change key. The ticket text says so; a test pins it.
- The rule lives in `packages/cli/src/evidence/` instead of `packages/core`: it needs Node's ANSI stripping, works with the CLI's one change key, and keeps the shared `packages/core/src/index.ts` out of this change. Scope was trimmed to match before `start`, and `docs/architecture/evidence.md` was added because its sentence about #399 needed updating.
- Not ported, by design: Stage 0 refuses a stored run that runs the test suite (#229) before re-running anything. That is this repository's proof rule, and #402 keeps it in `tools/evidence.mjs` in front of the product's `rerun`.
- `rerun --check` stays stricter than Stage 0's as before (it also fails on stale runs), so the shared cases use `--check` only on runs whose key is current.

## Untested until merge

- The shared cases and the drive ran only on macOS. On the Linux runner the cases need a rewrite's mtime to move past the record's; the gap is at least one Node start, far more than a kernel's timestamp tick. They also need `bash`, `git` and `node`, which the runner has.
