## Summary

You asked for a bold cut of the pre-push gate's time (target 61 s, at most 71 s) with the whole suite kept on every push. The gate now takes 66.5 to 69.4 s on a quiet machine, where `main` takes 171.0 s (−60 %), and 82 to 88 s where `main` takes 202 to 205 s beside other work (−58 %): the target is missed, and you chose in the session to ship this state. Tests of the CLI run the command in the test process instead of starting Node, tests start the real git binary, fixtures are built once and cloned, test suites of several gates queue machine-wide, and a plain `pnpm gate` runs the static rows and the suite at the same time. No test, title or assertion was removed (6117 tests before, 6175 now).

## Changes

- `packages/cli/src/testing` holds `runCli(args, { cwd, env })`: `aletha <args>` in a worker thread of the test process, answering like `spawnSync` (362 ms per call before, 4 ms now). 27 CLI test files and the `drive web` harness call it wherever they passed only `cwd` and `env`.
- `vitest.config.ts` puts a symlink to the git binary `xcrun -f git` names in front of the tests' `PATH` on macOS when the first `git` there is the `/usr/bin/git` shim (12.9 ms per start before, 6.0 ms now).
- `tools/evidence.test.mjs`, `tools/ticket/commands/scenarios.test.mjs` and four CLI test files build their scratch repository once per file and clone it per test; `keep-current-run`, `keep-current` and `catch-up` answer their stub `gh` in the test process.
- Outside CI the `test` row takes the lock `<os.tmpdir()>/aletha-test-lock` while vitest runs: one suite at a time per machine; a waiter takes over a dead holder's lock.
- Outside CI the `test` row gives vitest 70 % of the cores as workers (7 of 10) instead of half; `ALETHA_TEST_WORKERS=<n>` still overrides.
- A plain `pnpm gate` (also pre-push and `ship`'s own run) starts the bundle twice at once, `--phase static` and `--phase exec`, and prints one merged report with one verdict; any flag other than `--durations`, `--budget`, `--root` keeps it one run.
- `docs/architecture/gate-exec-time.md`, `parallel-work.md`, `one-command.md` and `gate.md` describe the above with every measured run.

## After merge

none

## Risks and deviations

- The target is missed: 66.5 to 69.4 s (three runs on a quiet machine, a fourth right after another run 77.0 s) against the required 71 s only on a quiet machine, and −60 % instead of −65 to −70 %. The plan's projection that 9 workers give 1.45 times the throughput of 5 did not hold on 4 performance and 6 efficiency cores.
- Deviation from the plan, decided by you in the session: the row caps vitest at 70 % of the cores instead of passing no cap. With 9 workers the gate was not faster (71.5 to 92.8 s, nine runs) and a timing test failed in 3 of 21 full runs (`process/group.test.ts`, a 60 s timeout each in `verify-skill/run.test.ts` and `gate/run.test.ts`, all three tests unchanged by this PR); with 7 or fewer workers none failed in 14 runs. Proof criterion P4 and the Goal are reworded for it in the issue; `ship --criteria-changed` records that.
- Files beyond the ticket's first Scope, all from the plan's contingency list or forced by the split: `tools/ticket/commands/scenarios.test.mjs` (its stub bundle answers the plain gate's second run; ship's gate report is otherwise unchanged), `tools/ticket/catch-up.test.mjs`, `tools/ticket/keep-current.test.mjs`, `packages/cli/src/evidence/rerun-cases.test.ts`, `packages/cli/src/evidence/change-key.test.ts`.
- CLI tests now run the command in a worker thread, not a process. Real processes remain for the bin's own start (`bin.test.ts`), stdin (`hook/hook.test.ts`), signals and kills (`correct/propose.test.ts`, `correct/propose-pull.test.ts`, `gate/run.test.ts`, `verify-skill/cleanup.test.ts`, `verify-skill/start.test.ts`), async `spawn`, and every program that is not the CLI; `cli.test.ts` pins parity for eight invocations. The thread keeps its modules loaded between the calls of one test file, so a module that reads the environment when it is loaded sees the first call's: the review found one such case, the `PATH=""` call of `verify-skill/cleanup.test.ts` (`ps.ts`), which went back to a process, so that file is unchanged.
- The full gate's report lists the static rows first, then `test` (the config's order had `test` fourth); the verdict's ids follow that order. Beside the suite the static rows take 46 to 64 s instead of 24 s, so a red static row shows later than `pnpm gate --phase static` shows it.
- The lock: a holder killed without cleanup is taken over only once its pid is gone; a pid reused by another process would make waiters wait until the gate's budget (1200 s) ends them. Two waiters that take over the same dead lock at the same moment may both run (the review reproduced it with injected hooks); that costs time, not correctness. A waiting row says once on stderr what it waits for.
- `tools/ticket/keep-current-run.test.mjs` failed once in a subagent's run with `ENOTEMPTY` in its cleanup: git's detached `git maintenance run --auto` was still writing. The file now sets `maintenance.auto=false` for its worlds; it passed in every later run.
- `tools/gate/launch.test.mjs`: the SIGTERM test now passes `--phase static` (one run); the split's signal path is covered by the pre-push Ctrl-C test, which checks that each of the two runs gets the signal once.

## Untested until merge

- The Linux time: CI's `gate-exec` runs `pnpm gate --phase exec --durations` (one run, no lock, vitest's own worker count); its `✔ test (<s> s)` line on this PR is the first Linux number.
- Several agents' gates queuing on the lock over hours of real work: the tests cover two rows at once, a dead holder and a live one, not a day of sessions.
