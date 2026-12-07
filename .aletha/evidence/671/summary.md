## Summary

After #670 you chose the safe part of what was left: core's tests share their workers, two more test worlds start no detached git maintenance, and the tests' compile cache no longer grows without bound. None of it moves the gate's time measurably: the suite took 61 to 65 s on `main` and 63 to 68 s on the branch in three runs each in turn, with every run slower than the one before it, and the gate stays at 66 to 69 s. What you get is 7 CPU-s less for core's tests, a cache that stops at three days of entries instead of 1.1 GB and growing, and the suite's process counts in the docs.

## Changes

- `vitest.config.ts` has two projects: `pure` runs `packages/core/src/**/*.test.ts` with `isolate: false`, `spawning` runs every other test file with a process per file as before. A failing test's line now names its project (`FAIL |spawning| tools/…`).
- `vitest.config.ts` starts a new compile cache directory once the present one is older than three days: the old one is moved aside in one step and removed in a detached process.
- `tools/ticket/catch-up.test.mjs` and `tools/ticket/keep-current.test.mjs` set `maintenance.auto=false` for their worlds, as `keep-current-run.test.mjs` does since #670.
- `docs/architecture/gate-exec-time.md` holds the counts (12 715 git starts, at least 1500 Node starts, the trial without isolation) and the measurements.

## After merge

none

## Risks and deviations

- No measurable gain for the whole gate. Measured in turn on a quiet machine, 7 workers, suite only: `main` 61.1, 62.7, 64.8 s (390, 398, 414 CPU-s), the branch 62.6, 63.5, 67.8 s (395, 400, 433 CPU-s); the runs drifted upward in the order they ran. The shared workers alone are measurable on a subset of 62 files: 20.3 to 21.2 CPU-s before, 13.5 to 13.7 after, four runs each in turn.
- The first test run after this merge moves the present cache directory aside (it has no birth file), so that run and the next starts of each module compile from scratch once; the same happens every three days.
- A run beside the one that replaces the cache directory loses its cache hits for that run and may write entries into the directory being removed; Node treats a missing or failed cache entry as a miss, so no result depends on it. Two runs that replace it at the same moment end with one new directory; a replacement that fails for any reason is swallowed and the run goes on with the directory as it is (the review found two ways the first version could fail the config's load; both are fixed).
- Core's tests now share module state within a worker. They are pure by `gate:boundaries` (imports only `zod` and `vitest`), and all 1233 pass shared; a core test that starts to keep state in a module would be seen by the next file in the same worker.
- `packages/cli/src/evidence/change-key.test.ts` (142 of the 1575 git calls that start maintenance) is left as it is: it is covered by a feature map, and the gain is about 1 CPU-s.

## Untested until merge

- The cache replacement on a machine whose present cache is days old and large while several gates run: the tests cover the rule with injected time and removal, not a 1 GB directory under load. On this machine the 1.1 GB directory was moved and removed in the background within seconds.
