## Summary

The test "fails a run past its budget when its app is slow to start" in `packages/cli/src/verify-skill/run.test.ts` sometimes hung until vitest's timeout in the pre-push gate. Running it under load showed why. Its fixture app's `launch()` waited for a `release` file using `fs.watch`. On macOS the watcher starts on another thread after `watch()` returns, so a file written in that gap never reaches the callback, and `launch()` waited forever. The two budget tests now pass their signals over a TCP socket on 127.0.0.1, where a message can't be missed. For a user of the CLI nothing changes; only the test file changes.

## Changes

- The slow-start test's app connects to a port the test listens on and waits in `launch()` until the test ends that connection. The connection replaces both the `launching` and `release` files.
- The driver of both budget tests sends its `ctx.tempDir()` over a socket to the test instead of writing `temp-dir.txt`. The test's file-watch helper `appears()` had the same gap: it checked the file once before its watcher was live. It is removed, and the test file no longer uses `fs.watch`.
- The `verify-drive` feature map's Gotcha on the budget tests now describes the socket hand-off and why `fs.watch` is not used. The map was added to the ticket's Scope because its `covers` match `run.test.ts`, and the feature was driven again.

## After merge

none

## Risks and deviations

- Reproduction before the fix, on this Mac (10 cores): 16 copies of the test ran at once next to 20 `yes > /dev/null` processes. 2 of 96 runs hung to the 30 s test timeout, then 5 of 128 with a stage log. All 5 stuck runs had written `release`, and none had `temp-dir.txt`, so the app's `launch()` never saw the release. A plain script that writes a file right after `fs.watch()`, run in 40 processes at once, missed the event in 7 of 40.
- After the fix, the same load ran 128 times with 0 failures. P1 captures a smaller loop that CI can run: 4 rounds of 8 copies at once next to one `yes` per CPU, 32 of 32 green.
- The cause was the fixture's watcher, not the `TestClock`, `expectBudgetEnds` or the process-group kill: every stuck run was still inside `launch()` (no `temp-dir.txt`) with the release file already written, and the test never ended the budget.

## Untested until merge

- The loop under load ran only on macOS. CI runs P1 again on Linux, where `fs.watch` uses inotify; the socket hand-off does not depend on either.
