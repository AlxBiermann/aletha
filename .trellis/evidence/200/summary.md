## Summary

Several agents running `pnpm gate` on this machine at once made the `test` check fail with unrelated 5-second timeouts, which blocked shipping. The gate now runs vitest with half the cores outside CI (5 workers on this 10-core machine instead of 9), and every test and hook gets 60 seconds instead of 5 and 10. Measured with four test suites at once, the slowest test took 17 s with the cap and 36 s without it, so four gates' tests now fit with room to spare. A gate running alone is about 40 % slower in its `test` check (about 75 s instead of 55 s on a busy machine); `TRELLIS_TEST_WORKERS=9` gives a lone session the old speed.

## Changes

- Outside CI the gate's `test` check passes vitest `--maxWorkers` with half the cores, at least 2; on GitHub Actions (`GITHUB_ACTIONS=true`) vitest keeps its own default, as before.
- `TRELLIS_TEST_WORKERS=<n>` overrides the cap everywhere; any value that is not a positive whole number turns `test` red at once with a message naming the variable.
- `vitest.config.ts` gives every test and hook 60 s.
- Per-test timeouts that only existed for a loaded machine are gone (in `tools/evidence.test.mjs`, `tools/ticket.test.mjs`, `tools/ticket/identity.test.mjs` and the `drive-web` tests, whose 30 s was below the new default); none of those tests needs more than 60 s alone (the slowest took 12 s).
- `docs/architecture.md` ("Parallel work", "Gates side by side") records the measurement, the variable and what one machine carries; the correction class `test-timeout-under-load` names its enforcer.

## After merge

none

## Risks and deviations

- A gate alone gets slower: the `test` check took 75–82 s instead of 54–57 s in two back-to-back pairs on this machine while other agents ran. With several suites at once the cap cuts the slowest test by a third to a half (two suites: 18 s → 10 s; three: 23 s → 15 s; four: 36 s → 17 s), but each suite is faster only from four on (two: 95 s → 107 s; three: 128 s → 153–155 s; four: 197–199 s → 180–182 s). The other agents' load rose between the uncapped and capped runs of two and three suites, which weighs against the cap there. Half the cores was the ticket's choice; what it buys is headroom against timeouts, not speed.
- Measurements ran once on 2026-11-22 between 15:15 and 15:40 beside other agents' work (load average 10 to 75), so absolute times carry that noise.
- `packages/cli/src/gate/run.test.ts` keeps its own 60 s override because #174 holds that file; its fixed 5 s wait for a killed process still fails under heavy load (#210).
- The stop hook still ends its gate after 150 s. Three capped suites at once took 153–155 s (128 s uncapped, at lower load), so the cap pushes that case over the limit and a stop then ends on `gate: timed out` (#209).
- `ship` still runs the test suite up to three times in a row (#206).

## Untested until merge

none
