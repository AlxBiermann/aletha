---
name: verify-reference-app
description: Launches the Aletha reference app (a FastAPI server that serves a one-page web UI and a JSON health route) and drives its counter, todo list, dark mode and health check in a headless browser with aletha drive web, recording screenshots as evidence. Use when verifying the app, checking a change to reference_app/, or capturing evidence for a change to it.
---

# Verify reference-app

This skill keeps the contract of `aletha verify lint`; `aletha verify doctor`, `list` and `drive`
run it. It never prints its own verdict: the runner does.

## Launch

`launch` in `app.mjs` starts the same server as `smoke.mjs` at the root of the repository, with
`ctx.start` and the environment's own interpreter:

```sh
.venv/bin/python -B -m uvicorn reference_app.web:app --host 127.0.0.1 --port 0 --workers 1 --no-use-colors --no-access-log
```

- One process: no `--reload`, one worker. `-B` keeps `__pycache__` out of the checkout. It does
  not go through `uv run`, which would sync the environment `doctor` just checked.
- No environment variables, no secrets, no sign-in, no database and no seed data: the server
  keeps nothing, and the page keeps only its dark-mode setting, in the browser's `localStorage`.
  So `launch` makes no data directory.
- There is no build. The page (`reference_app/static/`) is served from the checkout as it is, so
  a change is live at the next launch.
- Ready line, on standard error after `Application startup complete.`:
  `Uvicorn running on http://127.0.0.1:<port> (Press CTRL+C to quit)`. The `ready` pattern
  `/Uvicorn running on (http:\/\/127\.0\.0\.1:\d+)/` captures the URL (no trailing slash) that
  the drivers get as `app.url`. `launch` allows 30 seconds; measured, a whole drive (doctor,
  start, driver, stop) took 5 seconds (`health`) to 27 seconds (`dark-mode`), well inside the
  runner's default 300.
- The page and the health route come from that one origin; nothing loads from elsewhere (the
  page's Content-Security-Policy allows only `'self'`).
- With port 0, two instances can run side by side. Two drives of the same feature must not run
  at the same time: they share the browser session `verify-reference-app-<feature>-<hex>`, and
  the second `open` closes the browser of the first.

## Doctor

`aletha verify doctor` runs `aletha verify lint` on this folder, loads `app.mjs` and the drivers,
then `doctor` in `app.mjs`, which only reads and checks, in this order:

1. `uv` is on `PATH`. Fix: install uv, then run `uv sync --frozen --no-install-workspace --no-build`.
2. `.venv/bin/python` and `.venv/bin/uvicorn` exist. Fix: `uv sync --frozen --no-install-workspace --no-build`.
3. The environment matches `uv.lock`: `uv sync --frozen --no-install-workspace --no-build --check`
   exits 0. Fix: `uv sync --frozen --no-install-workspace --no-build`.

The app has no build, so `doctor` checks no build output. It does not check for the browser: the
first `open` of a drive reports a missing Playwright or Chromium with the command that installs
it.

## Drive

Run `aletha verify doctor` first, then `aletha verify drive <feature> [--record]`: the runner calls
`launch`, then the driver `drivers/<feature>.mjs`, then `stop()`, and prints the verdict. With
`--record` a pass is recorded beside the map and the map becomes `status: verified`.
`aletha verify list` prints the features and their status.

The drivers drive the page with `aletha drive web` in a headless Chromium with an empty profile,
always with `--session ctx.session`. Nobody signs in: the app has no accounts. Their handles are
roles and accessible names as `aletha drive web snapshot` prints them, taken from
`reference_app/static/index.html`: the button `Count: <n>` (targeted as
`role=button[name=/^Count: /]`), the textbox `New todo`, the button `Add`, the alert
`Enter a todo first`, the list items of the todo list and the checkbox `Dark mode`. Colours are
read with `style html background-color` and `style html color`, because `styles.css` paints the
root element. `health` opens `app.url` plus `/api/health` and reads the JSON the browser shows.
Each page driver ends by asserting `console error` prints `Errors: 0`.

## Evidence

A drive's transcript is on its standard output: every call with its label, command, output and
exit code, the address shown as `<url>`. With `--record` a pass also writes the run record
`features/<feature>.run.json`, which is committed.

Files a driver asks for go to `.aletha/.cache/drive/<session>/` at the top of this repository,
the session being `verify-reference-app-<feature>-<hex>` (measured from this checkout:
`verify-reference-app-counter-c25fe4c7`). The run's cleanup leaves the folder in place;
`.gitignore` keeps it out of git (`git check-ignore -v .aletha/.cache/probe` names
`.gitignore:7:.aletha/.cache/`). The drivers take these screenshots, each with a fixed `--name`
that the next run replaces, and the runner prints an `artifact: screenshot <path>` line for each
before its verdict:

- `counter`: `counter-2.png`, the button at `Count: 2`;
- `todos`: `todos-added.png`, the list with both todos;
- `dark-mode`: `dark-mode-after-reload.png`, the dark page after the reload;
- `health`: none; its transcript shows the answer.

The browser tool also leaves `cli.config.json` and, per run, `page-<time>.yml` and
`console-<time>.log` files in the same folder.

To capture a drive as a proof of a ticket's criterion:
`aletha evidence run P1 "<claim>" -- aletha verify drive <feature>`, `P1` being the id of the
criterion, then `aletha evidence artifacts P1`, which registers the screenshots from the
`artifact:` lines the runner prints before its verdict. These commands need
`.aletha/policy.json`, a branch `<branchPrefix><N>-…` and a fetched `origin/main`; this
repository has no `.aletha/policy.json` yet, so until it has, a drive's proof is its transcript
and its run record.

A proof drives the real user path (the clicks and keys a user makes on the page, the route a
monitor calls), never an internal setter or a test-only endpoint; it shows the action and the
state it produced, not only the last screen; it checks a side effect beside what is visible
(here: the dark-mode setting the browser keeps, through a reload); and it mocks nothing, since
the app has no outside system.

## Cleanup

The runner stops what `launch` started, removes its temp folders and closes the browser session
when a drive ends, however it ends; run `aletha verify cleanup` after a run that was killed.

`aletha verify cleanup` stops the process groups, closes the browser session and removes the
temp folders a killed run left (only those whose owner process is gone), and nothing else. For a
run killed with `kill -9` it closes the session that run recorded, never a session opened by
hand. A launch of this app creates no state of its own: no database, no data directory, and
`-B` writes no `__pycache__` (measured: after four recorded drives `reference_app/` held none,
and `pgrep -fl "$(pwd -P)"` listed neither the uvicorn server nor the Playwright session
`cliDaemon.js`, both of which it listed during a drive).

Neither the runner nor `aletha verify cleanup` removes evidence. `.aletha/.cache/drive/` stays
and grows with every run (the timestamped `page-*.yml` and `console-*.log` files add up: about
ten per run of `dark-mode`); once nobody needs
its files, remove it with `rm -rf .aletha/.cache/drive`.

## Helpers

The map format and how to add a feature are in `features/README.md`.

- `app.mjs` exports `INSTALL`, the install command as an array
  (`uv sync --frozen --no-install-workspace --no-build`), `doctor(ctx)` and `launch(ctx)`, which
  resolves to `{ url, stop }`.
- Each driver defines `web(label, args, expect = {})`, which runs
  `aletha drive web <args…> --session <ctx.session>` through `ctx.aletha` with `expect`
  (`includes`, `excludes`, `exit`) and resolves to `{ code, out }`. The drivers import nothing.
- `drivers/todos.mjs` also defines `read(label, expect = {})`, which takes a snapshot with
  `expect` and resolves to `{ items, field }`: the texts of the list items in page order and the
  text of the field "New todo" (`""` when empty); and `expectState(label, state, items, field = "")`,
  which fails the run unless `state` holds exactly those items in that order and that field text.
- `drivers/dark-mode.mjs` also defines `expectTheme(name)`, `name` being `"light"` or `"dark"`,
  which reads `style html background-color` and `style html color` and fails the run unless both
  equal that theme's values in its `themes` table.
