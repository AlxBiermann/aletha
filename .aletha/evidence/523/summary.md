## Summary

A drive killed with `kill -9` while its browser was open left Playwright's session process and its `chrome-headless-shell` running, also after `aletha verify cleanup`: Playwright starts them in a process group of their own, and cleanup only knew the groups the run had spawned. Now the run's process record names its browser session before the first `drive web` call, and `aletha verify cleanup` closes that session with the same `aletha drive web close` the run uses at its end. A drive stopped with Ctrl-C or a plain `kill` now closes its session itself. A session opened by hand is never touched by cleanup, whatever its name.

## Changes

- `aletha verify cleanup` closes the browser session a killed run recorded and prints `closed session <name> of <dir>`; `--dry-run` prints `would close session <name> of <dir>`.
- A close that fails prints the command to close it by hand, keeps the run's temp dir so the next `aletha verify cleanup` tries again, and exits 1.
- Only a session a killed run's record names as used is closed. Never closed: the session of a run that still runs (also when a later drive of the same feature reuses the killed run's session name), one of another skill, or one opened by hand with `aletha drive web --session`.
- `aletha verify drive` closes its browser session when it gets SIGINT, SIGTERM or SIGHUP; before, the session ran on for up to 15 minutes.
- The generator's web reference now says the session is closed however a drive ends; the skeleton's `Cleanup` sentence ("closes the browser session when a drive ends, however it ends; run `aletha verify cleanup` after a run that was killed") is now true and stays as it is.
- The `verify-drive` drive kills a real browser run with SIGKILL, checks that cleanup closes its session, and checks that a session opened by hand under a name one hex digit apart stays open.

## After merge

none

## Risks and deviations

- Scope grew after `start` by one file: `.agents/skills/verify-aletha/features/verify-lint.md`, whose `covers` include the changed core file (one gotcha line added, feature driven again).
- Before `start` the Scope was rewritten to name the files the fix needs (`run-dirs.ts`, `calls.ts`, `run.ts`, `process.ts`, the core test, the driver, the generator's `SKILL.md`, the `verify-install` map, `docs/architecture/verify-skill.md`) and P4 was added for the core plan test. The skeleton `template/verify-app/SKILL.md` was left out because its sentence is now true; that also kept clear of #521, which changes the `verify-new` map.
- A record written by an older CLI has no session; cleanup still reads it and closes nothing for it.
- Playwright puts the session's socket under the OS temp dir, so the close needs the run's `TMPDIR`. Cleanup has it, because it found the record there. On macOS a long scratch `TMPDIR` makes Playwright's daemon refuse to start, so the driver's session case runs in the real temp dir.
- The signal handler waits for the close (up to 60 s, usually about a second) before the CLI ends on SIGINT, SIGTERM or SIGHUP.
- The summary line `verify cleanup: stopped <n> process group(s), removed <m> temp dir(s)` does not count closed sessions (review nit, left as it is): each session gets its own line, and the summary line stays the same for tests and drivers that read it.

## Untested until merge

- The new `verify-drive` case with a real browser has run only on macOS; on the Linux runner it runs again as proof P2 in `gate-exec`.
