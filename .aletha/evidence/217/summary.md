## Summary

The ticket asked for two things: `aletha gate run` must not ignore a Ctrl-C or SIGTERM that arrives just as one check ends (#217), and the three copies of the code that runs child processes in their own process group (`gate run`, `correct propose`, `verify`) become one module (#332). Both are done. On `main` a SIGTERM caught as the first of two checks ended was dropped and the gate went on and printed `gate: GREEN`; now the gate ends by SIGTERM, kills the running check and prints no report. Reports, exit codes and budgets of all three commands stay as they were.

## Changes

- New module `packages/cli/src/process`: starts a command as the leader of its own process group, registers the group with the caller in the same step, kills the rest of the group when the leader exits and the whole group when the time budget ends, and holds the one group kill (`process.kill(-pgid)`) and the one signal forwarding of the CLI.
- `aletha gate run` installs its SIGINT, SIGTERM and SIGHUP handlers once, before the first autofix or check, and removes them after the last, instead of once per check; a signal between two checks now ends the gate.
- `aletha correct propose` and `aletha verify` run on the same module; their handlers stay where they were (once per run, before the first spawn).
- Tests: a new gate test for the signal between two checks, and four tests of the module (a grandchild does not outlive its leader; the budget kills a group whose members ignore SIGTERM; a SIGTERM to the parent ends the parent by SIGTERM and kills its whole group; also when the SIGTERM arrives the moment the group is spawned). Every check is by PID, none by process name, none with a timer.
- Docs: `docs/architecture/gate-runner.md` describes the module; one sentence each in `correction-loop.md` and `verify-skill.md` no longer calls the runners copies; the feature maps `gate-run`, `correct-propose`, `correct` and `verify-drive` are updated (`verify-drive` with one bullet naming the runner, since its `last_verified` was already today and `map-drift` needs the map changed). The drives `gate-run`, `correct-propose` and `verify-drive` are proofs P4 to P6; `correct` was driven by hand (`drive correct: ok`), with no proof of its own.

## After merge

none

## Risks and deviations

- Item 1 said "the second check never starts". It does start: libuv catches the signal at once but hands it to JavaScript only on the next turn of the event loop, and the gate starts the next check in the same turn. The handler then kills that check's group before the gate ends. The ticket says so since before `start` (decision paragraph and P1).
- Item 1 named `runChecks` as the place for the handlers; they sit one level up, around both the autofixes and the checks, because an autofix runs through the same runner and the window between the last fix and the first check would otherwise remain.
- `verify`'s graceful stop of a `ctx.start` process (SIGTERM, 5 s grace, then SIGKILL) has only one user and stays in `verify-skill/start.ts`; its existing test (`start.test.ts`, "sends SIGKILL to a process that ignores SIGTERM once the grace is over") still passes unchanged.
- Only the `gate-run` map lists `packages/cli/src/process/**` under `covers`; the `correct-propose` and `verify-drive` maps are shared with tickets in flight and were only touched where needed. A later change to the module makes `map-drift` demand a new `gate-run` drive, not the other two.
- The stop hook and the gate launcher under `tools/` run the vendored bundle, so they get this change with the next promote; nothing under `tools/` changed and no promote was run.

## Untested until merge

- Process groups were tested on macOS only. On Linux a SIGKILLed member stays a zombie until it is reaped, and `kill(-pgid, 0)` still reaches a group of zombies: the tests count a zombie as gone (`ps` state `Z`), which should hold there, but only the Linux runner shows it.
