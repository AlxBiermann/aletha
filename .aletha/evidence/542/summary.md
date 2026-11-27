## Summary

Two `node tools/evidence.mjs run` calls on the same ticket at the same time lost a run and left its transcript behind, which made the bundle invalid for every later command. Both evidence tools, Stage 0's `tools/evidence.mjs` and the product's `aletha evidence`, now write the bundle under one lock file and replace `evidence.json` through a temp file and a rename. Proofs still run side by side; only the few milliseconds of the write are serialized, so both runs are kept.

## Changes

- New `tools/lib/evidence-write.mjs` (Stage 0) and `packages/cli/src/evidence/lock.ts` (product): the lock `.aletha/.cache/evidence/<N>/lock`, the same file for both tools, taken by `link` with the writer's pid in it and removed in `finally`.
- `run` re-reads the bundle under the lock, upserts its own run by id, writes its transcript and renames a temp file over `evidence.json`; the early read before the proof takes the lock too.
- `rerun` collects the runs it rewrote and merges them by id into the bundle as re-read under the lock, so a `run` that lands while its proofs run is kept; when that `run` replaced a run `rerun` was rewriting, the rewrite is dropped with a line saying so and the newer run stays.
- A lock held by a live process is waited for up to 10 s, then refused naming the lock and the pid (with the `rm` for a pid that is no evidence run); a lock of a dead process, or one without a pid, is refused at once with `rm .aletha/.cache/evidence/<N>/lock` as the fix, unless its holder removed it while its pid was checked. Nothing is written in either case.
- The product's `evidence artifacts` registers under the same lock, and its `summary`, `page` and `rerun` read under it.
- Tests: one case table run by both tools' tests (each file names its twin), cases for a run landing during a rerun and for a rewrite dropped because its run was replaced, a stray transcript refused without writing; the `evidence` driver gains a case with two overlapping runs; the feature map and `docs/architecture/evidence.md` describe the lock.

## After merge

- A promote is due: `tools/vendor/aletha.mjs` does not carry the product's lock until then. From the repository root, `pnpm promote --check` reports the difference; the next promote PR (`pnpm promote`) carries it. Nothing in `tools/` runs the bundle's `evidence run`, `rerun` or `artifacts` today, so Stage 0's own lock already protects this repository.

## Risks and deviations

- A stale lock or a stray transcript needs a process killed inside a window of milliseconds (between taking and removing the lock, or between writing a new id's transcript and the rename). Neither is recovered automatically: the next command names the file and the fix, and it is removed by hand. Building recovery was out of scope.
- A transcript of a new id exists for a moment before the rename; a reader without the lock in that moment (the gate's `evidence` check, the product's `evidence check`) can see it as a stray file and fail once. Every other read of both tools (`summary`, `rerun`, `rerun --check`, `artifacts`, `page`) takes the lock, so they do not.
- The lock-behaviour cases are a table copied into both test files rather than a shared fixture: the cases under `fixtures/evidence/cases/` are bundle folders for the readers and cannot express a lock holder or a clock.
- `packages/cli/src/evidence/artifacts.ts` was not changed: its write goes through `writeBundle`, which now renames, and the call in `index.ts` holds the lock around it.

## Untested until merge

- The proofs ran on macOS. `link`, `rename`, `mkfifo` and `kill(pid, 0)` behave the same on the Linux runner, but only a `gate-exec` run there shows it.
