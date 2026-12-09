## Summary

The ticket asked that `aletha hook stop` keep a record of every stop it judges on a ticket branch,
for the break rate (#612). From now on each such stop appends one line to the ticket's
`.aletha/evidence/<N>/rounds.jsonl`: the session id, the time, the verdict (`green`, `red` or
`handoff`) and the ids of the checks that were red. Recording never changes what the hook decides.

## Changes

- `aletha hook stop` appends one line to `.aletha/evidence/<N>/rounds.jsonl` at every stop whose gate ran on a ticket branch, also when the policy says `"usage": "local"`.
- The verdict is `handoff` for the hand-over round, `green` for a green gate and `red` for every other red stop, including the release after the hand-over round.
- Nothing is recorded for an aborted stop, off a ticket branch, with the `blocked-<N>` marker, for a session that changed nothing since it started, for a gate the budget cut off, or for a hook failure.
- When the line cannot be written, the hook prints `hook stop: rounds not recorded: <message>` on stderr; the verdict and the loop guard's state stay the same.
- `runGate` now also returns `red`: the ids of the failed checks in file order, none on green.
- The "changed nothing since its start" check (#732) now ignores `.aletha/evidence/<N>/usage.jsonl` and `rounds.jsonl`. So a session that only asked a question still stops freely after another session's stop wrote those files. Before, the usage file alone already broke this unless the policy kept usage local.
- `docs/architecture/break-rate.md` gains a "Recording at a stop" paragraph; `session-start.md` and the `hook-stop` and `gate-run` feature maps describe the new line, field and fingerprint rule.

## After merge

none

## Risks and deviations

- Scope grew openly by six test files (`run.test.ts`, `run-builtin.test.ts`, `init/gate-plan.test.ts`, `hook.test.ts`, `edit.test.ts`, `untouched.test.ts`): they compare whole `runGate` results or build fake ones, and each now includes `red`. The `hook-edit` feature map covers `edit.test.ts`, so it changed with it and was driven again.
- Scope also grew by `fingerprint.ts`, `fingerprint.test.ts` and `docs/architecture/session-start.md`, from the review. The rounds file is written in the bundle even under `"usage": "local"`, so without this fix it would have gated a session that changed nothing. The same rule now covers `usage.jsonl` too.
- From the review too: `@aletha/core` now exports `ROUNDS_FILE` (`evidence.ts`, `index.ts`), so the fingerprint builds its pattern from core's names. The `evidence` feature map covers `evidence.ts`, so it was updated and driven again.
- A session that edits only those two files by hand now counts as unchanged. That is accepted: they are metrics and gate nothing.
- `fixtures/hook/**` stays unchanged: the drive uses the existing `red.json` and `green.json`.
- P3's test filter was narrowed from `-t "red"` (which also matched unrelated tests) to `-t "runGate red checks"`, the new tests only.

## Untested until merge

- This repo's own sessions do not write the file yet: the vendored hook (`tools/vendor/aletha.mjs`) and the Stage 0 bundle reader are updated in #870.
