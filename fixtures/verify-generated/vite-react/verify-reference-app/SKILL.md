---
name: verify-reference-app
description: Drives the Aletha reference app, a Vite and React single-page web UI with a counter, a todo list and a dark mode switch, in a headless browser through aletha drive web, and keeps the transcript and screenshots as evidence. Use when verifying the app or capturing evidence for a change to it.
---

# Verify reference-app

This skill keeps the contract of `aletha verify lint`; `aletha verify doctor`, `list` and `drive`
run it. It never prints its own verdict: the runner does.

## Launch

`launch(ctx)` in `app.mjs` starts the built app with `ctx.start`:
`pnpm run preview --host 127.0.0.1 --port 0 --strictPort`. `preview` is a script of `package.json`
(`vite preview`) and serves the build in `dist/`; port 0 lets the system pick a free port. The app
is ready when the server prints `➜  Local:   http://127.0.0.1:<port>/`, about a second after the
start, and `launch` resolves to that address. It sets no environment variable: the app reads none,
has no sign-in and loads everything from its own origin.

`launch` does not build. Build before the first drive and after every change to the source:
`pnpm run build`; `doctor` says when the build is missing or older than its source.

The app keeps no data on the server and needs no seed: the count and the todos live in the page's
memory and start empty on every page load, and the dark mode setting is in the browser's
`localStorage`, which is empty in every driver session. Two instances of the app may run side by
side, since each gets a port of its own, but two drives of one feature never run at the same
time: they share the browser session `verify-reference-app-<feature>`.

## Doctor

`aletha verify doctor` checks the skill folder and then runs `doctor(ctx)` in `app.mjs`, which
only reads and stops at the first thing that is missing:

- no `node_modules/vite/package.json`: `dependencies are not installed`; run
  `pnpm install --frozen-lockfile`.
- no `dist/index.html`: `the app is not built`; run `pnpm run build`.
- `index.html`, `vite.config.js`, `package.json`, `pnpm-lock.yaml` or a file under `src/` is
  newer than `dist/index.html`: `the build in dist/ is older than <file>`; run `pnpm run build`.

`doctor` does not check for the browser. The first `aletha drive web open` of a drive reports a
missing Playwright or browser together with the command that installs it.

## Drive

Run `aletha verify doctor` first, then `aletha verify drive <feature> [--record]`: the runner calls
`launch`, then the driver `drivers/<feature>.mjs`, then `stop()`, and prints the verdict. With
`--record` a pass is recorded beside the map and the map becomes `status: verified`.
`aletha verify list` prints the features and their status.

Each driver opens the address `launch` resolved to with `aletha drive web open` in the run's
session (`ctx.session`) and uses the page as a user does: `click` and `fill` on targets written
as a role with its accessible name (`role=button[name="Add"]`, `role=textbox[name="New todo"]`,
`role=checkbox[name="Dark mode"]`), as `aletha drive web snapshot` prints them, and `press Enter`
to submit. The app has no test ids and no tests of its own. After each action the driver takes a
snapshot and asserts what must be there and what must be gone; it asks
`aletha drive web console error` for the errors of the page, which must count `Errors: 0`. There
is no account: the app has no sign-in.

All three features pass. `dark-mode` also reads the page's colours with
`aletha drive web style html <property>` and loads the page again with `aletha drive web reload`,
which keeps the browser's `localStorage`.

## Evidence

Capture a drive as a proof with `aletha evidence run …`, for example
`aletha evidence run P1 "<claim>" -- aletha verify drive <feature>`.

A drive prints its transcript on standard output: every call with its label, command, output and
exit code, the app's address shown as `<url>`. Each driver saves screenshots with fixed names into
the session's output directory, `.aletha/.cache/drive/verify-reference-app-<feature>/`, which the
run's cleanup leaves in place: `counter.png`, `todos.png`, `dark-mode-off.png` and
`dark-mode-on.png`. `.gitignore` keeps `.aletha/.cache/` out of git. No feature records a video.

A proof of a change to this app drives the real page: the clicks and keys of a user, the state
before the action and after it, never a call into a component's state. The app writes nothing
outside the page, so there is no side effect to check beside what is visible, and nothing is
mocked.

## Cleanup

The runner stops what `launch` started, removes its temp folders and closes the browser session
when a drive ends, however it ends; run `aletha verify cleanup` after a run that was killed.

A launch creates no state: the server only reads `dist/`. In the transcript the step `stop pnpm`
prints `[ELIFECYCLE] Command failed.` and `killed by SIGTERM`: that is the server being stopped,
not a failure. A run leaves the session's output directory with its screenshots and with small
files of the browser tool (`page-<time>.yml`, `console-<time>.log`), which add up from run to run.
It is evidence and no run removes it; once nobody needs it,
`rm -r .aletha/.cache/drive/verify-reference-app-<feature>` does.

## Helpers

The map format and how to add a feature are in `features/README.md`.

`app.mjs` and the drivers share nothing. Every driver begins with the same local function
`web(label, args, expect)`, which runs `aletha drive web <args> --session <ctx.session>` through
`ctx.aletha` and resolves to the call's `{ code, out }`. `drivers/todos.mjs` has three more:
`listItems(snapshot)` and `inputText(snapshot)` read the todos and the text of the input out of a
snapshot, and `expectState(label, { todos, input })` takes a snapshot and fails unless both are
exactly as given. `drivers/dark-mode.mjs` has one: `expectMode(when, dark)` takes a snapshot and
two `style` readings and fails unless the checkbox and the page's colours are those of the given
mode.
