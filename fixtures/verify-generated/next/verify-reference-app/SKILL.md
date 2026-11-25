---
name: verify-reference-app
description: Launch the built Next.js app "Aletha reference app" (a web page with a counter, todos and a dark mode switch, and the route handler /api/health), drive those features as a user would and record that they pass. Use when verifying a change to the app, capturing evidence for it, or adding a feature to its feature map.
---

# Verify reference-app

This skill keeps the contract of `aletha verify lint`; `aletha verify doctor`, `list` and `drive`
run it. It never prints its own verdict: the runner does.

## Launch

`launch` in `app.mjs` starts the built app with the package's own start script,
`pnpm run start -H 127.0.0.1 -p 0` (`next start`, Next.js 16.4.6), in the app's root with
`NEXT_TELEMETRY_DISABLED=1` in its environment, so that no Next.js process of a run collects
telemetry. Port 0 lets the system choose a free port. The server prints
`- Local: http://127.0.0.1:<port>` and then `✓ Ready in <n>ms`: `launch` waits for the ready line
and resolves to the address of the `Local` line. A start takes about a second, of which
`pnpm run` spends most on checking the install (`Already up to date`); the default 60 seconds are
never reached.

The app is built before, not by `launch`: `NEXT_TELEMETRY_DISABLED=1 pnpm run build` in the
app's root (`next build`, about 10 seconds) writes the build to `dist/`, which `next.config.mjs`
names as `distDir`. Build again after every change to `app/`; `doctor` refuses an old build.
Never drive `pnpm run dev`: it compiles on the first request and adds its own button and console
messages to the page.

The app has no data directory, no database, no account and no environment variable of its own:
every launch is a fresh instance. The page loads only from its own origin. A second instance may
run beside the first, also another app's server: each gets its own port from the system. Two
drives of one feature never run at the same time: they share the browser session
`verify-reference-app-<feature>`, and the second `open` closes the browser of the first.

## Doctor

`aletha verify doctor` runs `doctor` in `app.mjs`, which only reads. It reports the first of:

- `dependencies are not installed`: `node_modules/next` is missing. Run
  `pnpm install --frozen-lockfile --ignore-scripts` in the app's root.
- `the app is not built (no dist/BUILD_ID)`: run `NEXT_TELEMETRY_DISABLED=1 pnpm run build` in
  the app's root.
- `the build is older than …`: a file or folder under `app/`, or `next.config.mjs`,
  `package.json` or `pnpm-lock.yaml`, changed after the build. Run the same build command again.
  A fresh checkout of these files counts as a change.

It does not check for the browser. The first `aletha drive web open` of a drive reports a missing
Playwright or browser together with the command that installs it.

## Drive

Run `aletha verify doctor` first, then `aletha verify drive <feature> [--record]`: the runner calls
`launch`, then the driver `drivers/<feature>.mjs`, then `stop()`, and prints the verdict. With
`--record` a pass is recorded beside the map and the map becomes `status: verified`.
`aletha verify list` prints the features and their status.

The drivers of the page (`counter`, `todos`, `dark-mode`) use `aletha drive web` in the run's
session `ctx.session`: `open` at the launched address, then `click`, `fill` and `press` on roles
with their accessible names as `snapshot` prints them (`role=button[name="Add"]`,
`role=textbox[name="New todo"]`, `role=checkbox[name="Dark mode"]`), and after each action a
`snapshot` that asserts the new state and that the old one is gone. The app has no tests and no
test ids; the names come from its own labels. Nobody signs in. The driver of the route handler
(`health`) needs no browser: it requests `/api/health` with `node` and `fetch` through `ctx.run`.
`dark-mode` is a draft that fails on purpose; `features/dark-mode.md` says what a driver cannot do
there.

## Evidence

Capture a drive as a proof with `aletha evidence run …`, for example
`aletha evidence run P1 "<claim>" -- aletha verify drive <feature>`.

A drive's transcript on its standard output shows every call with its label, command, output and
exit code. The page drivers save one screenshot each under a fixed name to
`.aletha/.cache/drive/verify-reference-app-<feature>/` in the repository (`counter.png`,
`todos.png`, `dark-mode-on.png`), which the next run replaces; beside them the browser tool
leaves `cli.config.json` and, for every call, a `page-<time>.yml` or `console-<time>.log`. The
run's cleanup leaves all of them. The repository's `.gitignore` must hold the line
`.aletha/.cache/` to keep them out of git. A recorded pass is `features/<feature>.run.json`,
committed with the skill.

A proof of this app drives the real user path: the clicks and keys on the page from its start
address, or the request a program sends, never a setter or an endpoint made for tests. It shows
the action and the resulting state, not only the last screen. The app writes nothing outside the
browser, so there is no side effect to check on the server; the setting that dark mode stores in
the browser is the one such effect, and `features/dark-mode.md` says why it is unproven. Nothing
is mocked: the app talks to no outside system.

## Cleanup

The runner stops what `launch` started, removes its temp folders and closes the browser session
when a drive ends, however it ends; run `aletha verify cleanup` after a run that was killed.

The stopped server ends with `[ELIFECYCLE] Command failed with exit code 143` in the transcript:
that is the runner's SIGTERM, not a fault. A launch creates no state: the server writes no data,
and `launch` asks for no temp folder. What stays is made outside a drive or kept on purpose: the
build in `dist/` (`rm -rf dist` removes it; the next drive then needs a new build), the run
records `features/*.run.json`, and the output directories under `.aletha/.cache/drive/`, which
grow by a few small files with every run; `rm -rf .aletha/.cache/drive/verify-reference-app-*`
removes them once nobody needs the screenshots.

## Helpers

The map format and how to add a feature are in `features/README.md`.

`app.mjs` holds one helper beside `doctor` and `launch`: `newest(path)`, the newest modification
time of a file or of a folder and everything below it, with which `doctor` compares the sources
with the build. Each page driver defines `web(label, args, expect)` for itself, which calls
`aletha drive web <args> --session <ctx.session>`. `drivers/todos.mjs` has `listed(snapshot)`, the
texts of the list items of a snapshot in order, `fieldText(snapshot)`, the text in the field
"New todo", and `expectState(snapshot, todos, field)`, which fails the run when list or field
differ. `drivers/health.mjs` has `request(label, method, expect)`, one request to `/api/health`.
The drivers share no file.
