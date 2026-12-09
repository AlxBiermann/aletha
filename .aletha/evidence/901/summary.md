## Summary

Ticket #901 asked why `perf.test.ts` once failed under load with ENOENT on `media-state.json`, and
for a fix of the cause. The cause is in the test runner `runCli`, not in `drive web`: the CLI runs in
a worker thread, and Node's worker threads cache the working directory. The main thread bumps
the cache's counter before it changes directory, so a worker that reads its directory in that gap
(while it starts, as the first `runCli` of a test file changes to the test's directory) keeps the
old one. The command then ran in the repository's checkout, wrote its state there, and printed the
same relative path, so only the test's read showed it. Now every call hands its directory to the
worker, which answers `process.cwd()` with it.

## Changes

- `runCli` (`packages/cli/src/testing`) sends each call's working directory to its worker thread,
  and the worker returns it from `process.cwd()` instead of Node's cached value.
- `docs/architecture/gate-exec-time.md` says so in its paragraph on `runCli`.

## After merge

none

## Risks and deviations

- Scope changed in the open: the ticket listed the `drive web` files as candidates; none of them
  changes, and the two `testing` files plus the doc replace them in `## Scope`.
- The reproduction (P1) forces the gap instead of waiting for a loaded machine to hit it: a preload
  (`--expose-internals --import`) pauses the test process's main thread for 300 ms between Node
  counting its first `chdir` and making it. Before the fix the first of the 20 runs failed exactly as
  in #802 (first test, ENOENT on `media-state.json`, the state file in the checkout's
  `.aletha/.cache/drive/aletha/`); after it all 20 pass. Without the pause, 7 700 worker starts
  under heavy CPU load never hit the gap: it is microseconds wide.
- The fix covers every test file that uses `runCli`, not only `perf.test.ts`: any could have run
  its first command in the wrong directory.

## Untested until merge

none
