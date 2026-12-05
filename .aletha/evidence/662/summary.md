## Summary

The omp module that `aletha init` writes reported "gave no verdict: spawnSync /bin/sh EPIPE" when the stop command exited before it read its input (a missing CLI, `exit 3`), hiding the real exit code and output; the same race made a test in `hooks-plan.test.ts` flaky in CI. Now both handlers of the module name `exit <status>` and the command's output whenever the command ran, and the run's error only when there is no status (a timeout, a failed spawn). The omp edit handler, which was silent on any failure, now also reports a run that does not exit 0 as context.

## Changes

- The generated omp module has one `runCause` function: `exit <status>` plus the last 20 lines (at most 2000 characters, behind `[earlier output cut]`) of stdout and stderr whenever the run has a status, even with an `EPIPE` on stdin; without a status the error message, or `killed by <signal>` when the error is only the `EPIPE` of a killed command.
- The `session_stop` handler holds a fresh stop with that cause when the command gives no verdict.
- The `tool_result` handler returns `The Aletha edit hook (<command>) gave no answer: <cause>` as context when the run gives no context and does not exit 0; a clean edit (exit 0, no context) stays silent.
- New "verdict" tests in `packages/cli/src/init/hooks-plan.test.ts` make the race certain: the command never reads stdin and the handler sends a megabyte, so both handlers must show `exit 3` and the output; a module with its limit cut to 200 ms shows the timeout's error, a missing working directory the failed spawn's. The flaky test is replaced by them.
- `docs/architecture/init-hooks.md` describes the cause rule and the edit handler's report.

## After merge

- Re-run `aletha init --harness omp` in a repo that uses omp to get the fixed `.omp/hooks/pre/aletha.ts` (the module is written whole).
- Open a follow-up ticket for this repo's protected `.omp/hooks/pre/aletha.ts`: line 87 prefers `result.error.message` over the exit status in the same way (`node tools/ticket.mjs new <file.md>` with `## Related` `- #662 (follow-up-of): same EPIPE pattern in the protected module`).

## Risks and deviations

- This repo's own `.omp/hooks/pre/aletha.ts` (protected, out of Scope) still has the same pattern at line 87 and was not touched; see "After merge".
- The edit handler now speaks on a failed run where it was silent before. `aletha hook edit` itself always exits 0 (its own failures go to stderr with exit 0), so this only fires when the command could not run as the CLI (missing CLI, timeout, crash).
- `packages/core/src/init-hooks.test.ts` is in Scope but needed no change: it holds no test named "verdict", and P1 counts the passes of both files together.

## Untested until merge

- That a live omp session shows the new cause text: no harness runs in the tests or in CI; the tests load the generated module with a stand-in for omp's API.
