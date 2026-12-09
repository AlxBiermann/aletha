## Summary

The test "fails a run past its budget when its app is slow to start" in `packages/cli/src/verify-skill/run.test.ts` sometimes hung until vitest's timeout in the pre-push gate. Running it under load showed why. Its fixture app's `launch()` waited for a `release` file using `fs.watch`. On macOS the watcher starts on another thread after `watch()` returns, so a file written in that gap never reaches the callback, and `launch()` waited forever. The two budget tests, and the two-copies case of the `verify-drive` driver that had the same wait, now pass their signals over a TCP socket on 127.0.0.1, where a message can't be missed. For a user of the CLI nothing changes; only the test and the driver change.

## Changes

- The slow-start test's app connects to a port the test listens on and waits in `launch()` until the test ends that connection. The connection replaces both the `launching` and `release` files.
- The driver of both budget tests sends its `ctx.tempDir()` over a socket to the test instead of writing `temp-dir.txt`. The test's file-watch helper `appears()` had the same gap: it checked the file once before its watcher was live. It is removed, and the test file no longer uses `fs.watch`.
- The `verify-drive` driver's two-copies case had the same gap: the first copy waited for a `go` file with `fs.watch`, and the driver's `appears()` waited for `opened` the same way. Now the first copy connects to a port the driver listens on and waits until the driver ends that connection. The driver was added to the ticket's Scope after the review.
- The `verify-drive` feature map describes both socket hand-offs and why `fs.watch` is not used. The map was added to the ticket's Scope because its `covers` match `run.test.ts`, and the feature was driven again.

## After merge

none

## Risks and deviations

- P1 has no rejecting case: with its load (4 rounds of 8 copies next to one `yes` per CPU), the test also passed 32 of 32 before the fix, and on Linux, where CI runs it, inotify has no such gap. It shows that the test still passes under load, not that the fix works. The evidence for the fix is the heavier reproduction below, run by hand on macOS.
- Reproduction before the fix, on this Mac (10 cores): 16 copies of the test ran at once next to 20 `yes > /dev/null` processes, with a 30 s test timeout. 2 of 96 runs hung to the timeout, then 5 of 128 with a stage log. All 5 stuck runs had written `release`, and none had `temp-dir.txt`, so the app's `launch()` never saw the release. A plain script that writes a file right after `fs.watch()`, run in 40 processes at once, missed the event in 7 of 40.
- After the fix, the same load ran 128 times with 0 failures.
- To run it again, in a checkout of `origin/main` before this PR (before the fix) or of this branch (after it), run this script, the one used for every count above. It ran as `bash loop.sh 6 16 20` for the 2 of 96 (6 rounds of 16 copies at once, next to 20 `yes` processes) and as `bash loop.sh 8 16 20` for the 5 of 128 and the 128 after the fix (8 rounds):

  ```sh
  rounds=$1; par=$2; burn=$3
  pids=(); for i in $(seq $burn); do yes > /dev/null & pids+=($!); done
  trap 'kill ${pids[@]} 2>/dev/null' EXIT
  pass=0; fail=0
  for r in $(seq $rounds); do
    runs=()
    for p in $(seq $par); do
      pnpm exec vitest run --config vitest.config.ts packages/cli/src/verify-skill/run.test.ts -t "slow to start" --testTimeout=30000 > /dev/null 2>&1 &
      runs+=($!)
    done
    for j in ${runs[@]}; do if wait $j; then pass=$((pass+1)); else fail=$((fail+1)); fi; done
  done
  echo "TOTAL pass=$pass fail=$fail"
  ```

- A search of `packages/`, `tools/`, `.agents/` and `fixtures/` for `fs.watch` found one more wait: `devToolsPort` in `.agents/skills/verify-aletha/drivers/drive-web.mjs` (line 719). It checks `DevToolsActivePort` once right after `watch()`, so the same gap exists. There a miss can't hang: the watcher has a 10 s abort signal, and a miss fails the drive with `Chromium wrote no DevToolsActivePort`. It belongs to the `drive-web` feature, outside this ticket's Scope, so it is left as it was. Every other `watch(` match is Vue's `watch` in ESLint rule tests and fixtures.
- The cause was the fixture's watcher, not the `TestClock`, `expectBudgetEnds` or the process-group kill: every stuck run was still inside `launch()` (no `temp-dir.txt`) with the release file already written, and the test never ended the budget.

## Untested until merge

- The loop under load ran only on macOS. CI runs P1 again on Linux, where `fs.watch` uses inotify; the socket hand-off does not depend on either.
