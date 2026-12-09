## Summary

The ticket asked that a red gate run before a push leave a trace for the break rate (#612): the
stop hook skips `test`, so a red suite only shows before a push and was forgotten. From now on
`aletha gate run --record pre-push` appends one line to the ticket's
`.aletha/evidence/<N>/rounds.jsonl` after a red run on a ticket branch: the time and the ids of
the red checks. Recording never changes the report or the exit code.

## Changes

- `aletha gate run --record pre-push` appends `{ "schema": 1, "at": …, "source": "pre-push", "red": [<ids>] }` to `.aletha/evidence/<N>/rounds.jsonl` in the judged tree (`--root`, else the working directory) after a red run, when that tree has a ticket branch (`branchPrefix` + `<N>-…`) checked out.
- A green run, a branch that is no ticket branch, a detached HEAD and a run without the flag append nothing.
- `--record` with any other value, and `--record` with `--edited` or `--fix`, are refused with exit 1 and one stderr line before the config is read.
- When the line cannot be written (missing or invalid policy, git failure, write error), the run prints `gate: rounds not recorded: <message>` on stderr after the report; the report and the exit code stay the same.
- `docs/architecture/break-rate.md` gains a "Recording before a push" paragraph (CI's `gate-exec` runs are not recorded; a red run counts once per `gate run` call); `gate-runner.md` names the flag; the `gate-run` feature map and its driver cover it.

## After merge

none

## Risks and deviations

- The logic lives in `packages/cli/src/gate/run-record.ts`; `run.ts` registers the option and wraps its `runGate` call in `recordedRun`, which refuses a bad `--record` first and records after the run.
- New fixture `fixtures/gate/record/.aletha/policy.json` (prefix `bot/`), under the Scope's `fixtures/gate/**`.
- The branch is read without the variables that point git at another repository (`gitEnv`, as the gate's results file does): git sets `GIT_DIR` for every hook, and the line must go to the judged tree's ticket, not the pushing repository's.

## Untested until merge

- This repo's own pre-push hook does not pass the flag yet: the vendored bundle and `.githooks/pre-push` change in #870.
