---
name: verify-reference-app
description: Drives the Electron desktop app "Aletha reference app" (counter, todos, dark mode, the Electron version from the main process) in its real window over aletha drive web attach, and captures transcripts and screenshots as evidence. Use when verifying a change to main.js, preload.cjs, renderer.js, index.html or styles.css, or capturing evidence that a feature of the app works.
---

# Verify reference-app

This skill keeps the contract of `aletha verify lint`; `aletha verify doctor`, `list` and `drive`
run it. It never prints its own verdict: the runner does.

## Launch

`launch(ctx)` in `app.mjs` starts the app through the repository's own start script
(`package.json`: `"start": "electron ."`) with pnpm, the package manager `pnpm-lock.yaml` and
`packageManager` name:

```sh
pnpm run start --hidden --remote-debugging-port=0 --user-data-dir=<temp folder>
```

- `--hidden` is the app's own switch (`main.js`) for opening its window without showing it, so a
  drive puts nothing on the screen.
- `--remote-debugging-port=0` lets the system pick the DevTools port; nothing is fixed, nothing
  collides.
- `--user-data-dir` is a folder from `ctx.tempDir()`: the profile (`localStorage`, caches) of
  that one run, which the runner removes after it. Every launch starts with an empty profile.

The app reads no environment variable, has no sign-in, no server, no database and no seed data.
The ready line is the one Electron prints on its standard error before it opens the window,
`DevTools listening on ws://127.0.0.1:<port>/…`; `launch` takes the port from it and resolves to
`http://127.0.0.1:<port>`, the DevTools address the drivers attach to (not a page to open). A
start takes about two seconds on macOS; the defaults (60 seconds for the ready line, 300 for the
run) are ample.

A second instance may run beside it: each has its own port and profile. Two drives of the same
feature from this folder must not run at the same time, because they share the session name.

On Linux `launch` runs the same command under `xvfb-run -a`, since Electron needs a display there.
That start is unproven: every drive so far passed on macOS.

## Doctor

`aletha verify doctor` checks the skill folder (lint, the exports of `app.mjs` and the drivers),
then runs `doctor(ctx)`, which only reads:

- `node_modules/electron` is there; otherwise the dependencies are not installed: run
  `pnpm install --frozen-lockfile`.
- Electron's binary is there: `node_modules/electron/path.txt` and the executable it names below
  `node_modules/electron/dist/`. An install that ran no scripts leaves it out; run
  `pnpm exec install-electron`.
- On Linux, `xvfb-run` is on the path; otherwise install the package `xvfb`.

The app has no build step: Electron loads `main.js`, `preload.cjs`, `index.html`, `renderer.js`
and `styles.css` as they are. `doctor` does not check for Playwright's browser: the app's own
Electron is the browser, and `attach` reports what is missing.

## Drive

Run `aletha verify doctor` first, then `aletha verify drive <feature> [--record]`: the runner calls
`launch`, then the driver `drivers/<feature>.mjs`, then `stop()`, and prints the verdict. With
`--record` a pass is recorded beside the map and the map becomes `status: verified`.
`aletha verify list` prints the features and their status.

Every driver begins with `aletha drive web attach <app.url> --session <ctx.session>` on the running
app and never calls `open`: the app loads its page from its own files. From there it uses
`snapshot`, `click`, `fill`, `press`, `reload`, `style`, `console` and `screenshot` of
`aletha drive web`, always with `--session ctx.session`. The handles are roles and accessible
names as `aletha drive web snapshot` prints them, from `index.html`: `heading "Aletha reference app"`,
the button `Count: <n>` (targeted as `role=button[name=/^Count: /]`), the region `Todos` with
`textbox "New todo"`, `button "Add"` and the `alert` `Enter a todo first`, and
`checkbox "Dark mode"`. The app has no test ids. Each driver asserts the state before and after
each action, and ends with `console error` reading `Errors: 0`. A driver never calls `close` and
never quits the app: the runner stops it.

## Evidence

A drive's proof is its transcript on standard output (each call with its label, command, output
and exit code) and, after `--record`, its run record `features/<feature>.run.json`. This
repository has no `.aletha/policy.json`, so neither `aletha evidence run` nor
`aletha evidence artifacts` is used here.

Screenshots go to the session's output directory `.aletha/.cache/drive/<session>/` at the top of
this repository, which the run's cleanup leaves in place and `.gitignore` keeps out of git
(`.aletha/.cache/`). Each has a fixed name that the next run replaces: `counter-2.png`,
`todos-added.png`, `dark-mode-on.png` and `app-version.png`, each taken after the assertion that
proves the state it shows. The browser tool also leaves its own files there
(`cli.config.json`, `page-<time>.yml`, `console-<time>.log`). `aletha evidence artifacts` records
the screenshots a transcript names in its `artifact:` lines.

A proof meets this standard: the real user path (clicks and keys in the app's window, never a
call into the page or a test-only switch); the action and the state it produced, asserted before
and after; side effects checked beside what is visible (this app has none outside its page: the
dark-mode setting lives in the page's `localStorage`, which a reload reads back); and no mock,
since the app talks to no outside system.

## Cleanup

The runner stops what `launch` started, removes its temp folders and closes the browser session
when a drive ends, however it ends; run `aletha verify cleanup` after a run that was killed.

`stop` ends the process group `ctx.start` started: pnpm, Electron's launcher and Electron with its
helper processes. Closing the session does not end the app; the runner stops the app first and
closes the session after it. So a passing transcript ends with a `stop pnpm` block that holds
`Electron exited with signal SIGTERM` and pnpm's line about a failed command with `exit 1`, and a
close block that says `closed: session <name> was not open`; none of that is a failure. The only
state a launch creates is the profile in the temp folder, which the runner removes.

What stays is the drive output directory `.aletha/.cache/drive/`, which grows with every run (the
timestamped files of the browser tool add up). Evidence is never removed by the skill; once
nobody needs those files, remove them with `rm -rf .aletha/.cache/drive`.

## Helpers

The map format and how to add a feature are in `features/README.md`.

`app.mjs` exports `doctor(ctx)` and `launch(ctx)`, which the runner calls. Each driver defines
the same local `web(label, args, expect)`, which calls `ctx.aletha(["drive", "web", ...args,
"--session", ctx.session], { label, ...expect })`. `drivers/todos.mjs` also reads the list's items
from a snapshot (`items(out)`), `drivers/dark-mode.mjs` compares the colours of `html` with
`expectColours(when, colours)`, and `drivers/app-version.mjs` reads the installed Electron version
from `node_modules/electron/package.json`. Nothing is shared between files.
