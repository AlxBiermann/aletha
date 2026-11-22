## Summary

`main` went red at 5cae8c7 because one test of `trellis gate run` failed in CI: after the gate was ended by SIGTERM, the check it had been running was still alive. This was a real defect, not just a slow test: the gate started a check first and only then set up the code that kills the check when the gate gets SIGINT, SIGTERM or SIGHUP. A signal arriving in between ended the gate and left the check running. Under load (load average about 40 to 90 on this machine) that happened in 8 of 25 runs of a check that signals the gate at its start, and in 5 of about 144 runs of the CI test's exact sequence; with the fix, 0 of 58 and 0 of 56. The gate now sets up the signal handling before it starts the check, and the test that failed no longer depends on a fixed 5-second wait.

## Changes

- `trellis gate run` installs its SIGINT, SIGTERM and SIGHUP handling before it starts a check, so a signal at the very start of a check also stops that check. If starting the check fails outright, the handling is removed again.
- New tests raise SIGTERM inside the gate's start of the check, and make that start fail; the first fails on the code of 5cae8c7, the second on this branch's first commit, and both pass now.
- The tests that wait for a killed process wait until it is gone, limited by the test suite's 60-second timeout, instead of giving up after 5 seconds; the processes they wait for now outlive that limit, and any process a test is still waiting for when it fails is killed when the file ends.
- The test file's own 60-second timeout setting (`SLOW_TESTS`) is gone; the suite-wide one in `vitest.config.ts` is the same.
- The correction is recorded in `.trellis/corrections.jsonl` (class `signal-handler-installed-late`).

## After merge

none

## Risks and deviations

- Ticket #210 described this failure as a load flake with a too-short wait. The reproduction showed the wait was not the cause: when the test failed, the check's shell and its `sleep` were still running, never signalled. The wait and `SLOW_TESTS` were changed anyway; everything #210 asks for is done here, so #210 needs no further work.
- A failing wait now shows up as a test timeout after 60 seconds instead of an assertion failure after 5 seconds.
- The review found one older, narrower gap: a signal that arrives just as a check ends can be dropped, and the gate goes on with the next check. It is filed as #217.

## Untested until merge

- The push run on `main` after the merge, which runs the full exec gate on Linux.
