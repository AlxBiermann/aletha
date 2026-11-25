## Summary

The required CI job `gate-exec` had a 10-minute limit and already took up to 7 minutes 17 seconds, so a few more tests would have cancelled it and blocked every open pull request. Its limit is now 20 minutes. The job also prints how long each gate check took, and `docs/architecture.md` ("Gate architecture") holds a table of where the time went on the ten pull-request runs before this one. The largest avoidable cost, the test suite running twice in the same job, is filed as #206 and not fixed here.

## Changes

- `gate-exec` stops after 20 minutes instead of 10.
- The exec gate step of `gate-exec` runs `pnpm gate --phase exec --durations`, so its log shows each check's seconds, for example `✔ test (149.2 s)`.
- `pnpm gate` takes the new flag `--durations` everywhere; without it the report is unchanged, so the stop hook, pre-push and the product runner's parity test see the same output as before.
- `docs/architecture.md` ("Gate architecture") has the measured table: about 2.5 minutes for the test suite, up to 3.7 minutes for re-running proofs, of which a whole-gate proof that runs the test suite again takes the most.

## After merge

none

## Risks and deviations

- Durations print only with the flag, never on `CI=true` alone, as the ticket was tightened to say before work began: the product runner's parity test runs in CI with `CI=true` and compares Stage 0's default report byte for byte.
- The exec phase has a single check (`test`), so "split by check" in CI means the test suite against everything else; the per-proof times come from the timestamps GitHub puts on each proof line of the evidence re-run.
- This pull request's own proofs include `pnpm gate`, so its `gate-exec` run also pays for the test suite twice until #206 is done.

## Untested until merge

No run has gone past 10 minutes yet, so the new limit has not been exercised. The `--durations` output shows in this pull request's own `gate-exec` log once that job runs.
