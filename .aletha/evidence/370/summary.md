## Summary

#370 asks that a generated `verify-<app>` skill counts as verified only when a passing run of exactly its current files is recorded (PRD J1 step 4: a skill whose run fails stays a draft). `trellis verify drive <feature> --record` now writes `features/<feature>.run.json` after a pass and sets the map's `status: verified` and `last_verified`; after a failure it removes the record and sets `status: draft`. `trellis verify lint` refuses a map marked `verified` without a matching record, reports how many features are verified, and with `--require-verified` refuses a draft skill. A record is evidence for a reviewer, not a signature: one written by hand with the right hashes passes, and the docs say so.

## Changes

- New `--record` on `trellis verify drive`: it hashes `app.mjs`, `drivers/<id>.mjs` and the map (without its `status` and `last_verified` lines) before the run; after a pass with those files unchanged it writes the record (`schema`, `feature`, `verdict: "ok"`, `date`, `trellis` version, `files` with the three sha256) through a temp file and a rename, then sets the map's `status: verified` and `last_verified` in place, every other byte kept, and prints `recorded features/<id>.run.json: features/<id>.md is verified, last_verified <date>`.
- After a failed run, a timeout, or a file changed during the run, `--record` removes the record first and then sets `status: draft` (keeping `last_verified`), printing `features/<id>.md is a draft; removed features/<id>.run.json`; a changed file or a failed write fails the step `record`. Without `--record` nothing is written.
- `trellis verify lint` checks every map with `status: verified`: no record, a record that is no JSON or not valid by the schema (a failing verdict included), a record for another feature, a date other than `last_verified`, other files, or a changed or missing file each give one line `features/<id>.md:<line> status verified without a recorded passing run of these files (<reason>); run trellis verify drive <id> --record`. A record without its map is a finding; a record next to a `draft` or `stale` map is ignored.
- The ok line is now `verify lint ok: <name> (<n> feature(s), <k> verified)`; `--require-verified` exits 1 on a skill with no verified feature. `trellis verify list` shows a `verified` map without a matching record as `unrecorded`. Record findings do not stop `verify doctor` or `verify drive`, so a stale skill can be driven and recorded again.
- The record schema and the pure rules are in `packages/core/src/verify-skill-record.ts` (re-exported by `verify-skill.ts`); the file IO in `packages/cli/src/verify-skill/record.ts`. Tests in `verify-skill-record.test.ts` and `record.test.ts`.
- `docs/architecture/verify-skill.md` has a section on run records: what a record binds (feature, verdict, day, CLI version, the three files), what it does not (`SKILL.md`, modules imported from elsewhere in the skill, the app's source), and that a forged record is not detected; `docs/architecture/repo-contracts.md` lists the record as a contract.
- The `verify-lint` and `verify-drive` maps and drivers of `verify-trellis` cover the new behaviour (the record cases of `verify-drive` run through a real browser); the fixture skills' `features/README.md` names the command, and `verify-ok` stays a draft.

## After merge

none

## Risks and deviations

- The ticket's record shape gained `"verdict": "ok"` (edited into the ticket before `start`), so the record names its verdict and a failing one is refused by the schema.
- The `--require-verified` refusal adds ` (features: <ids>)` after the message the ticket specifies, so the user sees which feature ids the `<feature>` of the fix stands for.
- A record that cannot be read (for example `EACCES`) is a finding of its map (`features/<id>.run.json cannot be read: EACCES`), not a refusal of the whole skill; only records of maps marked verified are read at all (review finding).
- The schema lives in a new file `packages/core/src/verify-skill-record.ts`, re-exported by `verify-skill.ts`, because that file is close to the 400-line limit; the ticket's Scope and P7's test path were changed before `start` accordingly.
- `SKILL.md` is deliberately not hashed: the run never reads it, and an edit there would make every feature's record stale. A helper module that `app.mjs` or a driver imports from elsewhere in the skill is not hashed either; the contract keeps helpers in those files, and #446 (Backlog) makes `verify lint` enforce that or binds such modules.
- The record's `date` is the UTC day of the run, so a run shortly after local midnight east of UTC carries the day before.
- `ship` merges `main` after #440, which may add a sentence to `features/verify-drive.md`; this branch was started with `--allow-overlap` on the orchestrator's decision and does not touch `packages/cli/src/verify-skill/host.ts`.
- `tools/vendor/trellis.mjs` is not re-promoted (not asked by the ticket), so the vendored CLI still prints the old ok line until the next promote.

## Untested until merge

- Everything ran on macOS only; no Linux runner has run the tests or proofs (no Actions minutes until 2026-12-01). P1, P2, P4, P6 and P8 start a headless Chromium through Playwright, as the earlier `verify drive` proofs do.
- The atomic writes rely on `rename` within one folder, which Linux and macOS both provide; only macOS has run them.
- The unreadable-record test makes the record mode 000; a runner that runs tests as root reads it anyway, and the test then expects the record to match instead (it checks `process.getuid()`).
