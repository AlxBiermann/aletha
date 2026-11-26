## Summary

Two checks failed only when the machine was very busy. The budget test of `aletha verify drive` let a 5-second wall-clock budget race the app's start, so at high load the budget ended before the test's driver wrote the file the test reads (`ENOENT … temp-dir.txt`). The `verify-drive` driver's `playwright cli list --all` call had no deadline and once hung for 15 minutes. For a user of the CLI nothing changes: same budget, same refusal line, same clean-up.

## Changes

- `runVerify` takes its budget from the run's `Clock` (an optional `clock` in its options, the system clock by default) and gives the same clock to the waits of the run's calls; only the browser close after the run keeps its own 60 s wall-clock limit, as before. The CLI passes no clock, so a real run is still stopped on wall time.
- The budget test now runs `runVerify` in the test process with a test clock and ends the budget only after the driver has written `temp-dir.txt` (seen through `fs.watch`): no timer, no sleep, no retry.
- A new test, "fails a run past its budget when its app is slow to start", holds the app's `launch()` until the test writes a release file, checks that the run asked the clock for exactly its 5000 ms budget while the app was held, then releases it and asserts the same verdict and clean-up.
- The `verify-drive` driver's `playwright cli list --all` goes through an exported `listSessions(command, timeoutMs)`; every caller passes the Playwright binary and 120 s, and a call still running then is killed with SIGKILL and fails the drive with `playwright cli list --all: killed (SIGKILL) after 120 s`.
- The `verify-drive` feature map names both in its Gotchas, has `last_verified: 2026-11-26`, and the feature was driven again with a real browser.

## After merge

none

## Risks and deviations

- Reproduction before the fix, without machine load: a scratch script outside the repo ran the old test's skill copy through the old CLI with `--timeout 5`, and the app's `launch()` waited for a release file that the script wrote only after the run had ended. The run ended with `✖ timeout: no verdict after 5 s` and reading `temp-dir.txt` failed with `ENOENT`, the same error as the failed gate. The same script without the hold found the file. That confirmed the cause the ticket describes.
- The real wall-clock budget is still proved by the unchanged `verify-slow` step of the `verify-drive` drive (`--timeout 2` ends with `✖ timeout: no verdict after 2 s`, P5) and by the unchanged CLI tests in `record.test.ts` and `start.test.ts`.
- `closeSession` in `run.ts` still bounds the browser close with its own 60 s `AbortSignal.timeout`. The ticket does not cover it, so it is left as it was.
- The driver's other `spawnSync` calls without a deadline (`ps`, the CLI calls, `aletha()` in `scripts/drive.mjs`) stay as they were, as the ticket says.

## Untested until merge

- The tests and proofs ran only on macOS. The Linux runner has not run the in-process budget tests (`fs.watch` on a temp folder, the fixture app started from a test worker) or P4's SIGKILL on a `node -e` child.
