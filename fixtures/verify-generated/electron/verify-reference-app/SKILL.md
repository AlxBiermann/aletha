---
name: verify-reference-app
description: Drives the Aletha reference app, an Electron desktop app with one window (counter, todos, dark mode, Electron version), over its DevTools port as a user would, and keeps a transcript, screenshots and run records as evidence. Use when verifying the app, after a change to its page, preload, main process or Electron version, or when a change to it needs a proof.
---

# Verify reference-app

This skill keeps the contract of `aletha verify lint`; `aletha verify doctor`, `list` and `drive`
run it. It never prints its own verdict: the runner does.

## Launch

`launch` runs the repository's own start script (`start` in `package.json`, which is `electron .`):
`pnpm run start --hidden --remote-debugging-port=0 --user-data-dir=<folder>`. There is no build and
no server; the app loads `index.html` from the checkout.

- `--hidden` is the app's own switch (`main.js`): the window opens without being shown.
- `--remote-debugging-port=0` opens a DevTools port the system picks. The ready line is
  `DevTools listening on ws://127.0.0.1:<port>/…`, and `launch` takes the port from it. The window
  comes a moment later; `attach` waits for it.
- `--user-data-dir` is an empty temp folder of the run. The app keeps one thing, the dark-mode
  setting in `localStorage`, and it goes there. Counter and todos live in memory.
- The app needs no environment variable, no account, no seed data and no network, and `launch`
  sets none.
- A whole drive took between 20 and 95 seconds, start included; the runner's 300 seconds and the 60
  seconds of `ctx.start` are enough.
- Port and profile are the run's own, so a second instance may run beside it. Two drives of the
  same feature from this checkout may not: they share one session name.
- On Linux `launch` puts `xvfb-run -a` in front, because Electron needs a display. That is
  unproven: the skill was only run on macOS.

## Doctor

`aletha verify doctor` checks this skill's files, then what the app needs. It changes nothing.

| It reports                                                     | Fix                                  |
| -------------------------------------------------------------- | ------------------------------------ |
| `dependencies are not installed`                               | `pnpm install --frozen-lockfile`     |
| `the installed dependencies are not those of pnpm-lock.yaml`   | `pnpm install --frozen-lockfile`     |
| `Electron's binary is not installed`                           | `pnpm exec install-electron`         |
| `xvfb-run is not on the path` (Linux only)                     | install the package `xvfb`           |

The binary is a download of its own: an install without scripts leaves it out. A missing
Playwright is not checked here; the first `attach` of a drive reports it.

## Drive

Run `aletha verify doctor` first, then `aletha verify drive <feature> [--record]`: the runner calls
`launch`, then the driver `drivers/<feature>.mjs`, then `stop()`, and prints the verdict. With
`--record` a pass is recorded beside the map and the map becomes `status: verified`.
`aletha verify list` prints the features and their status.

Every driver begins with `attach` of `app.mjs`, which puts an `aletha drive web` session on the
running app; none opens a URL, and `app.url` is the DevTools endpoint, not a page. From there the
drivers click, type and reload as a user does and assert on snapshots, on computed colours
(`style`) and on `console error`. The handles are roles with their accessible names as
`aletha drive web snapshot` prints them, which come from `index.html`: `button "Add"`,
`textbox "New todo"`, `checkbox "Dark mode"`. The runner stops the app; a driver never quits it.

Nothing here reaches what is not the page: the application menu, native dialogs, and what happens
when the app is quit and started again.

## Evidence

A drive prints its transcript on standard output: every call with its label, output and exit code.
A recorded pass leaves `features/<feature>.run.json` beside the map, which is committed. Transcript
and run record are a drive's proof: this repository has no `.aletha/policy.json`, so
`aletha evidence` does not run here. To keep a transcript, send it to a file:
`mkdir -p .aletha/.cache/drive && aletha verify drive <feature> > .aletha/.cache/drive/<feature>.txt`.

The screenshots go to `.aletha/.cache/drive/<session>/` at the top of the repository, one folder per
feature, and the transcript names each in an `artifact:` line before the verdict. Each has a fixed
name, so the next run replaces it: `counter-3.png`, `todos-alert.png`, `todos-list.png`,
`dark-mode-on.png`, `electron-version.png`. The browser tool leaves its own small files there too.
`.gitignore` keeps `.aletha/.cache/` out of git.

The standard a proof meets:

- It takes the real user path, clicks and keys in the window, not a call into the page's code or an
  internal setter.
- It shows the action and the state it produced, not only the last screen.
- It checks side effects beside what is visible. The app has one, the stored dark-mode setting, and
  a reload shows it.
- It mocks nothing: the app talks to no outside system.

## Cleanup

The runner stops what `launch` started, removes its temp folders and closes the browser session
when a drive ends, however it ends; run `aletha verify cleanup` after a run that was killed. It
stops the process groups, closes the session and removes the temp folders such a run left, and
nothing else.

Closing a session leaves the app running; the runner's stop is what ends it, with all of Electron's
helper processes. A passing transcript therefore ends with `Electron exited with signal SIGTERM`,
`Command failed with exit code 1` and `session … was not open`. None of these is a failure.

A launch creates one thing, the profile in the run's temp folder, and it goes with the run. The
output folder `.aletha/.cache/drive/` stays and grows with every run: neither the runner nor
`aletha verify cleanup` removes evidence. Once nobody needs its files, a person removes it with
`rm -rf .aletha/.cache/drive`.

## Helpers

The map format and how to add a feature are in `features/README.md`. A driver imports from
`app.mjs` and Node's built-in modules only. `app.mjs` exports, beside `doctor(ctx)` and
`launch(ctx)`:

- `attach(ctx, app)`: attaches the run's session to the app and resolves to
  `web(label, args, expect = {})`. `web` runs `aletha drive web <args>` in that session; `label`
  names the call in the transcript, `args` is the list of action and arguments, `expect` is
  `{ exit, includes, excludes }`. It resolves to `{ code, out }`. A call whose arguments need `--`
  (`style` of a custom property) goes to `ctx.aletha` directly, since `web` puts `--session` last.
- `texts(ctx, out, role)`: the text of every element with that role in the snapshot `out`, in order,
  `""` for one without a text. It fails the drive on a line it cannot read: extend it then, never
  skip the line.

Helpers inside one driver:

- `todos.mjs`: `shows(label, { todos, field, alert })` takes a snapshot and compares the rows, the
  field and the alert, each a list of texts, with what is given.
- `dark-mode.mjs`: `isLight(label, includes = [])` and `isDark(label, includes = [])` assert the box
  and both colours, and that the snapshot holds `includes`; `colours(name, { background, text })`
  asserts the two colours; `reload()` counts one, then reloads.
- `electron-version.mjs`: `showsVersion(label)` takes snapshots until the version line has a text,
  then compares it with the installed version.
