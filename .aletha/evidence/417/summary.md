## Summary

`aletha correct propose` could lose a Ctrl-C or SIGTERM that arrived while it ran git: with `--no-run` on a pull request commit, or when a check file was refused at the cited commit, it printed its result and exited 0 or 1 instead of ending by the signal. Now every git and `tar` call it makes while its signal handlers are installed runs awaited on the CLI's process-group runner, so the signal is handled while git runs: `propose` kills git, removes its temp copies and ends by the signal (exit 143 for SIGTERM in a shell), as `gate run` and `verify` do.

## Changes

- `correct propose` runs git and `tar` through the process-group runner (`superviseGroup` in `packages/cli/src/process`) once its signal handlers are installed: reading a pull request's bundle, `git archive` and extracting the cited commit.
- A signal during one of these calls kills that git or `tar` process group, removes the `aletha-propose-*` copies and ends `propose` by the signal, also when it would have ended without a check run.
- A new test puts a `git` on `PATH` that signals its parent, then runs the real git, and checks both cases (`--no-run` on a pull request commit, a refused check file) end by SIGTERM with no copy left; it uses no timer or sleep.
- The feature maps `correct-propose.md` and `correct.md` describe the behaviour; both features were driven again.

## After merge

- A promote is due: the vendored bundle `tools/vendor/aletha.mjs` still has the old `propose`. Carry the fix into it with a Promote ticket like #549, whose branch runs `pnpm promote` and commits `tools/vendor/`; you merge it (protected path).

## Risks and deviations

- Git calls made before the handlers are installed (validating the proposal, `ls-files`) stay synchronous: no temp directory exists then and a signal ends the process at once by default.
- The awaited git and `tar` calls have no time budget, as the `spawnSync` calls before had none; a signal still ends them. Their output keeps the old 256 MiB cap: beyond it the process group is killed and `propose` refuses, for git with `cannot run git: printed more than 256 MiB` (before: `… ENOBUFS`), for `tar` with `cannot extract the files of <commit>: printed more than 256 MiB`. A spawn that fails at once (`E2BIG`) refuses with `cannot run git: <error>` as before.
- A signal that arrives after the last git call, in the few synchronous steps before `propose` returns (printing, removing the copies), can still be lost; that window holds no process and no long work.
- Review nit not changed here: on output beyond the cap, `runGrouped` kills the group by the leader's PID even if output arrives after the leader exited (the PID could be reused), exactly as the shared runner's `runShell` does; a fix belongs to `packages/cli/src/process`, outside this ticket's Scope.

## Untested until merge

- The test and both drives ran on macOS only; the Linux runner (`gate-exec`, dash as `/bin/sh`) runs the fake `git` script for the first time.
