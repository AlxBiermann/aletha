## Summary

The `gate-exec` job ran the whole test suite on one worker: the CI runner has two cores, vitest's default uses one fewer, and the gate's `test` check passed no worker count in CI. Now the check passes every core in CI (at least 2), so the suite runs on two workers there. Outside CI nothing changes (half the cores, at least 2), and `TRELLIS_TEST_WORKERS` still overrides everywhere. With `--durations`, as `gate-exec` runs it, the `test` line now also names the cores the runner reports and the worker count, so the log shows how many workers ran.

## Changes

- In CI (`GITHUB_ACTIONS=true`) the `test` check runs vitest with `--maxWorkers` set to every core the machine reports (`os.availableParallelism()`), at least 2.
- Outside CI the worker cap stays half the cores, at least 2; `TRELLIS_TEST_WORKERS` still wins in and outside CI, and a bad value still turns `test` red before vitest starts. Its error now names the default for the environment it runs in.
- `pnpm gate --durations` prints the `test` line as `✔ test (N s; 2 cores, --maxWorkers=2)`; without `--durations` the report is unchanged.
- `docs/architecture.md` records the measurement under "`gate-exec` time" and corrects the "Gates side by side" sentence that said CI keeps vitest's default.

## After merge

none

## Risks and deviations

- The measured gain is nil so far. Before (the ten last successful pull-request runs of PRs merged into `main`, 2026-11-23, one worker): the `test` check took 203.3 to 338.6 s (median 286.0 s), the whole `gate-exec` job 298 to 457 s (median 375 s). After, this PR's first run (45195628648): the runner reported 2 cores, `test` took 309.7 s with two workers, the job 553 s (175 s of it a slow browser install, usually 14 s). The nine other `gate` runs of 14:04 to 14:36 UTC with one worker took 225.8 to 356.5 s (median 269.5 s) for `test`, so the runner's spread hides whatever the second worker saves. This PR's second run (45198556829, 14:50 UTC): 2 cores, `test` 295.1 s, the job 388 s (browser install 30 s). My guess is that the processes the tests spawn already kept the second core busy. The change is harmless (no test turned flaky with two workers), but on its own it does not shorten `gate-exec`; merging it is your call. #303 (Node's compile cache for spawned processes) targets the cost that seems to dominate.
- Where the core count appears was settled before `start`: on the `--durations` line of the `test` check (a change to `tools/gate/run.mjs` and its test, added to the ticket's Scope and proof criteria), not in a new workflow step, so `.github/workflows/gate.yml` stays untouched.
- With two workers on two cores, tests that spawn processes compete for the CPU. Every test has 60 s; if one turns flaky in CI, it is reported, not given a longer timeout here.

## Untested until merge

none
