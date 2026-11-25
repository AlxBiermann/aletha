## Summary

`pnpm gate --phase exec --durations` (Stage 0) prints each check's seconds on its line, and the `gate-exec` job relies on that for its time measurements. The product runner had no such flag, so `pnpm gate` could not move to it without losing those times (#247). Now `trellis gate run --durations` prints them exactly as Stage 0 does, for example `✔ test (149.2 s)`. Without the flag the output is unchanged, byte for byte. Nothing in this repo uses the flag yet: it reaches `pnpm gate` only through the promote ticket #384.

## Changes

- `trellis gate run --durations` (and `runGate`'s `durations` option) ends each check's status line with its seconds, one decimal: `✔ id (12.3 s)`, `✖ id (1.0 s)`, and `– id (no changed files) (0.0 s)` for a skipped check. A check that timed out shows the time until it was killed, and a check the budget left unrun shows `(0.0 s)`.
- The detail blocks, the `fix:` lines, the last line (`gate: GREEN` or `gate: RED (<ids>)`) and the exit code are the same with and without the flag.
- The seconds come from a monotonic clock that is read when a check starts and when it ends, never from a timer. `runGate` takes a `clock` option so tests can fix the seconds. The budget's deadline does not use that clock.
- The flag works together with `--only`, `--phase`, `--changed`, `--root` and `--budget`. `trellis hook stop` does not pass it.
- New tests in `packages/cli/src/gate/run.test.ts`: one compares the product's report with Stage 0's `runGate({ durations: true, clock })` byte for byte for a passing, a skipped, a red, a timed-out and an unrun check; one checks the exact report of `--durations` together with `--root`, `--phase`, `--only` and `--changed`; one checks the CLI flag against the same run without it. The existing parity tests still prove that the report without the flag matches Stage 0.
- The `gate-run` driver runs `--durations` next to the green, red, `slow.json`, `--changed` and `--root` reports. The feature map `gate-run` and `docs/architecture/gate-runner.md` describe the flag.

## After merge

none

## Risks and deviations

- Before `start` I removed the Scope line `packages/cli/src/gate/run-exec.ts`: the timing lives in `run.ts` (`runChecks`), so `run-exec.ts` is unchanged.
- Stage 0 reads its clock around every check, including a skipped one. The product never starts a skipped or unrun check, so it reads no clock for them and prints `(0.0 s)`, as the ticket asks. The parity test gives Stage 0 a clock that gives those checks 0 s.
- P5 is captured as `pnpm gate --phase static`, as the criterion says.

## Untested until merge

- The new tests and the driver ran on macOS only, once with `CI=true` and no GitHub token. On the Linux runner, the timed-out check in the parity test relies on the same 3-second budget and process-group kill that the existing budget parity test already uses there.
