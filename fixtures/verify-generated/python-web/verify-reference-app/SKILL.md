---
name: verify-reference-app
description: Launches the Aletha reference app (a FastAPI server with a static web page) from this checkout, drives its counter, todo list, dark mode and health endpoint in a headless browser with aletha drive web, and records passing runs and screenshots as evidence. Use when verifying a change to reference_app/ or capturing evidence that the app's page or its /api/health route still works.
---

# Verify reference-app

This skill keeps the contract of `aletha verify lint`; `aletha verify doctor`, `list` and `drive`
run it. It never prints its own verdict: the runner does.

The app is one FastAPI module, `reference_app/web.py`: it answers `GET /api/health` with
`{"ok":true}` (the function lives in `reference_app/domain/`) and serves the page from
`reference_app/static/` (`index.html`, `app.js`, `styles.css`). Its title is "Aletha reference
app". There is no account, no database and no seed data.

## Launch

`launch(ctx)` in `app.mjs` starts the server the same way the repository's `smoke.mjs` does, with
the environment's own interpreter (never `uv run`, which would sync the environment first):

```sh
.venv/bin/python -B -m uvicorn reference_app.web:app --host 127.0.0.1 --port 0 --workers 1 --no-use-colors --no-access-log
```

- One worker, no reloader; `-B` writes no `__pycache__` into the checkout.
- `--port 0`: the system picks a free port. The ready line, on standard error after
  `Application startup complete.`, is `Uvicorn running on http://127.0.0.1:<port> (Press CTRL+C to quit)`;
  the `ready` pattern `/Uvicorn running on (http:\/\/127\.0\.0\.1:[1-9]\d*)/` captures the URL
  (without a trailing slash) that the drivers get as `app.url`.
- No environment variables, no secrets, no migrations, no seed step. The start takes about a
  second; the start timeout is 30 seconds and the whole run keeps the default 300.
- There is no build: the page is served straight from `reference_app/static/`, so a change to
  the Python code or a static file is live at the next launch.
- The app keeps no data on the server. The page keeps the dark-mode setting in the browser's
  `localStorage`, which lives in the drive's own headless browser profile and starts empty in
  every run; todos and the count live only in the page's memory.
- The page loads only from its own origin (its Content-Security-Policy allows `'self'` and
  `data:`), so no `--allow-origin` is needed.
- Two instances may run side by side (each gets its own port, nothing is written to disk), but
  two drives of the same feature from this folder never run at the same time: they share a
  browser session name, and the second `open` closes the browser of the first.

## Doctor

`aletha verify doctor` runs `doctor(ctx)` in `app.mjs`, which only reads. It checks, in order:

1. `uv` is on `PATH`. Fix: install uv, then run `uv sync --frozen --no-install-workspace --no-build`.
2. `.venv/bin/python` and `.venv/bin/uvicorn` exist. Fix: `uv sync --frozen --no-install-workspace --no-build`.
3. The environment matches `uv.lock`: it runs the install with `--check`
   (`uv sync --frozen --no-install-workspace --no-build --check`), which changes nothing, and
   reports `the environment is outdated` unless it exits 0. Fix: `uv sync --frozen --no-install-workspace --no-build`.

There is no build to check. `doctor` does not check for the browser: the first `drive web open`
of a drive reports a missing Playwright or Chromium with the command that installs it.

## Drive

Run `aletha verify doctor` first, then `aletha verify drive <feature> [--record]`: the runner calls
`launch`, then the driver `drivers/<feature>.mjs`, then `stop()`, and prints the verdict. With
`--record` a pass is recorded beside the map and the map becomes `status: verified`.
`aletha verify list` prints the features and their status.

Each driver uses `aletha drive web` with the run's session (`ctx.session`): it opens `app.url`
(or `app.url + "/api/health"`), acts with `click`, `fill`, `press` and `reload`, and asserts on
`snapshot` output with `includes`/`excludes`, on computed colours with `style html …`, and on
`console error` (`Errors: 0`) at the end. Nobody signs in.

Handles are roles and accessible names as the snapshot prints them, taken from
`reference_app/static/index.html`: the heading "Aletha reference app", the button whose name
starts with `Count: ` (targeted as `role=button[name=/^Count: /]`), the textbox "New todo", the
button "Add", the alert "Enter a todo first", the checkbox "Dark mode". The todos are `listitem`
lines of the list under the heading "Todos". The page has no test ids; the repository's own
tests (`test_web.py`, `smoke.mjs`) check only the title and the health route.

## Evidence

Every drive prints its transcript on standard output: each `drive web` call with its label,
command, output and exit code, the app's address shown as `<url>`. A `--record` pass also leaves
the run record `features/<feature>.run.json`, which is committed with the skill.

Files the drivers ask for go to the session's output directory
`.aletha/.cache/drive/<session>/` at the top of this repository, which the run's cleanup leaves
in place. `todos` saves the screenshot `todos.png` after the list is asserted and `dark-mode`
saves `dark-mode.png` after dark mode is asserted; `counter` and `health` save no file. The
browser tool also leaves `cli.config.json`, `page-<time>.yml` and `console-<time>.log` there.
`.aletha/.cache/` is kept out of git by line 7 of `.gitignore`
(`git check-ignore -v .aletha/.cache/probe`).

To capture a drive as a proof: `aletha evidence run P1 "<claim>" -- aletha verify drive <feature>`,
then `aletha evidence artifacts P1`, `P1` being the id of a proof criterion of the ticket whose
change the drive proves. The runner prints one `artifact: screenshot <path>` line for each file
before its verdict, and `evidence artifacts` registers those; every file has a fixed `--name`.
These commands need `.aletha/policy.json`, a branch `<branchPrefix><N>-…` and `origin/main`
fetched; this repository has no `.aletha/policy.json` yet, so here `evidence run` is refused with
exit 1 (`the ticket branch prefix (branchPrefix) comes from .aletha/policy.json, which cannot be
used`) and a drive's proof is its transcript and its run record.

A proof drives the real user path (the page's own buttons and fields, the real HTTP route), not
an internal setter or a test-only endpoint; it shows the action and the resulting state, not only
the last screen; it checks side effects beside what is visible (here the setting kept in the
browser, read back after a `reload`); and it mocks nothing: the app has no outside system.

## Cleanup

The runner stops what `launch` started, removes its temp folders and closes the browser session
when a drive ends, however it ends: at the run's end and on Ctrl-C or a `kill`. After a run that
was killed with `kill -9`, `aletha verify cleanup` stops the process groups that run left, closes
the browser session it recorded (`closed session <session> of <dir>`; no session opened by hand)
and removes its temp folders, and nothing else. `aletha verify cleanup --dry-run` shows what it
would do.

A launch creates no state of its own: no data directory, no database, and `-B` keeps
`__pycache__` out of the checkout. The only thing that stays is the evidence: the output
directory `.aletha/.cache/drive/` grows with every run (screenshots are replaced, the timestamped
browser files add up), and neither the runner nor `aletha verify cleanup` removes it. Once nobody
needs its files, remove it with `rm -rf .aletha/.cache/drive`.

## Helpers

The map format and how to add a feature are in `features/README.md`.

- `app.mjs` exports `INSTALL`, the repository's install as an array
  (`["uv", "sync", "--frozen", "--no-install-workspace", "--no-build"]`, from `smoke.mjs`), which
  `doctor` uses for its check and its fixes; `doctor(ctx)`; and `launch(ctx)`, which resolves to
  `{ url, stop }`.
- Each driver defines its own `web(label, args, expect = {})`: it runs
  `aletha drive web <args…> --session <ctx.session>` through `ctx.aletha` with
  `{ label, ...expect }` (`includes`, `excludes`, `exit`) and resolves to `{ code, out }`.
  Because it puts `--session` last, a call that needs `--` before its arguments goes to
  `ctx.aletha` directly.
