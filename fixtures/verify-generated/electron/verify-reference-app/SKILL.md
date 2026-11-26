---
name: verify-reference-app
description: Starts the Aletha reference app, an Electron desktop app with one window, without showing it, attaches to it and drives its counter, todo list, version line and dark mode box as a user would, with a transcript and screenshots as evidence. Use when verifying the app or capturing evidence for a change to it.
---

# Verify reference-app

This skill keeps the contract of `aletha verify lint`; `aletha verify doctor`, `list` and `drive`
run it. It never prints its own verdict: the runner does.

## Launch

`launch(ctx)` in `app.mjs` starts the app with the repository's own start script (`start` in
`package.json`, which is `electron .`) and three switches:

    pnpm run start --hidden --remote-debugging-port=0 --user-data-dir=/path/of/a/temp/folder

- `--hidden` is the app's own switch (`main.js`): the window is created but not shown, so a run
  puts nothing on the screen.
- `--remote-debugging-port=0` opens a DevTools port the system picks. The ready line is the one
  Electron prints on its standard error once the port is open,
  `DevTools listening on ws://127.0.0.1:<port>/…`; `launch` reads the port from it and resolves
  to `http://127.0.0.1:<port>`. That address is the app's DevTools endpoint, not a page.
- `--user-data-dir` is a folder from `ctx.tempDir()`: the profile, with the `localStorage` that
  holds the dark mode setting, is new in every run and removed after it.

The app has no build, no server, no environment variable, no login and no seed data. The ready
line came within a few seconds of the start; a drive of one feature took about half a minute on
a busy machine, because every call of a driver is a process of its own. The
port and the profile belong to the run, so a second instance may run beside it; two drives of
the same feature must never run at the same time, because they share one session name.

On Linux the same command is started under a virtual display, `xvfb-run -a pnpm run start …`:
Electron needs a display there and a run's environment holds no `DISPLAY`. That start is
unproven: every drive of this skill so far ran on macOS.

## Doctor

`aletha verify doctor` runs `doctor(ctx)` in `app.mjs`, which only reads:

- `node_modules/electron` is missing: the dependencies are not installed. Fix:
  `pnpm install --frozen-lockfile --ignore-scripts`, then `pnpm exec install-electron`.
- `node_modules/electron/path.txt`, or the executable it names below
  `node_modules/electron/dist/`, is missing: Electron's binary is not installed (it is no package;
  an install without scripts leaves it out). Fix: `pnpm exec install-electron`.
- On Linux, `xvfb-run` is not on the path. Fix: install the package `xvfb`.

It does not check for the browser tooling of `aletha drive web`: the first `attach` of a drive
reports a missing Playwright with the command that installs it.

## Drive

Run `aletha verify doctor` first, then `aletha verify drive <feature> [--record]`: the runner calls
`launch`, then the driver `drivers/<feature>.mjs`, then `stop()`, and prints the verdict. With
`--record` a pass is recorded beside the map and the map becomes `status: verified`.
`aletha verify list` prints the features and their status.

Every driver begins with `aletha drive web attach <the launch's address> --session <ctx.session>`,
which waits for the app's window and puts a `drive web` session on it. A driver never opens a
URL: the app loads its page itself, from its own files. After that the drivers use `snapshot`,
`click`, `fill`, `press`, `console` and `screenshot` on that session. The handles are roles with
their accessible names as a snapshot prints them (`role=button[name="Count: 0"]`,
`role=textbox[name="New todo"]`, `role=button[name="Add"]`, `role=checkbox[name="Dark mode"]`);
the app has no test ids. Its only test is the smoke `smoke.mjs` (`pnpm run smoke`), which reads
the page through element ids in code it runs inside the page and so gives a driver no handles.
Each driver asserts the state before and after its actions in snapshots and ends with
`console error` showing `Errors: 0`.

The main process is not driven. What it does is asserted where it reaches the page: the version
line (feature `version`).

`counter`, `todos` and `version` pass. `dark-mode` is a draft whose driver fails on purpose at
the end; its map says what is missing.

## Evidence

Capture a drive as a proof with `aletha evidence run …`, for example
`aletha evidence run P1 "<claim>" -- aletha verify drive <feature>`.

A drive's transcript is on its standard output: every call with its label, command, output and
exit code, and at the end a block `stop pnpm` with what the app printed after its ready line.
Each driver saves one screenshot of its end state, `<feature>.png`, into the session's output
directory `.aletha/.cache/drive/verify-reference-app-<feature>/` in the app's repository; the
next run of the feature replaces it. The directory survives the run's cleanup and must stay out
of git: `.aletha/.cache/` belongs in the repository's `.gitignore`. No driver records a video:
the page's Content-Security-Policy allows no inline styles, and `video chapter` logs a console
error in such a page.

A proof meets this standard: the real user path (clicks and keys on the app's window, not an
internal setter or a test-only endpoint); the action and the resulting state, not only the last
screen; side effects checked beside what is visible (this app writes none besides the dark mode
setting in its profile, which no driver can read); a mock only where production already has a
boundary to an outside system (this app has none).

## Cleanup

The runner stops what `launch` started, removes its temp folders and closes the browser session
when a drive ends, however it ends; run `aletha verify cleanup` after a run that was killed.

Closing the session does not end the app: the runner's `stop()` does, with every helper process
of Electron, and no process of the app was left after a drive. The runner stops the app before
it closes the session, so a passing transcript ends with a block `stop pnpm` that holds
`… Electron exited with signal SIGTERM`, pnpm's `Command failed with exit code 1` and `exit 1`,
and a closing block that says the session `was not open`: that is the normal end, not a
failure. A launch creates only the profile
in the run's temp folder, which the runner removes. What stays is the output directory
`.aletha/.cache/drive/verify-reference-app-<feature>/` with the screenshot and the small files
the browser tool writes on every call (`page-<time>.yml`, `console-<time>.log`); these add up
from run to run. Once nobody needs the screenshots, `rm -rf .aletha/.cache/drive` removes them.
Evidence that was captured as a proof is never removed.

## Helpers

The map format and how to add a feature are in `features/README.md`.

`app.mjs` and the drivers share nothing. Each driver defines `web(label, args, expect)`, which
runs `aletha drive web <args> --session <ctx.session>` through `ctx.aletha`. `drivers/todos.mjs`
has two more of its own: `listIs(label, todos, expect)` takes a snapshot and fails unless the
list holds exactly those todos in that order, and `fieldIsEmpty(label, out)` fails when the
field "New todo" holds text in that snapshot. `app.mjs` has `onPath(name)`, which `doctor` uses
to look for `xvfb-run`.
