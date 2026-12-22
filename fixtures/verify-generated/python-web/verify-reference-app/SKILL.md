---
name: verify-reference-app
description: Drives the Aletha reference app (python-web), a web page with a counter, todos and a dark mode plus a health route, served by FastAPI, in a real browser and records that its features pass. Use when verifying the app, after a change to reference_app/ or its dependencies, or when a change to it needs evidence.
---

# Verify reference-app

This skill keeps the contract of `aletha verify lint`; `aletha verify doctor`, `list` and `drive`
run it. It never prints its own verdict: the runner does.

## Launch

`launch` in `app.mjs` starts one uvicorn process from the installed environment:
`.venv/bin/python -B -m uvicorn reference_app.web:app --host 127.0.0.1 --port 0 --workers 1 --no-use-colors --no-access-log`.
The command and its flags are those of the repository's own `smoke.mjs`. It sets no environment
variable: the app reads none, needs no secret and has no sign-in.

- Ready line, on standard error: `Uvicorn running on http://127.0.0.1:<port> (Press CTRL+C to quit)`.
  `--port 0` lets the system choose a free port, and `launch` takes the address from this line.
- A start, the first included, takes less than three seconds. Nothing is built: the page's files are served from
  `reference_app/static/` as they are, so a change is live at the next launch.
- The server keeps no data. The page keeps the dark mode setting in the browser's
  `localStorage`, and every run has a new, empty browser profile.
- Instances can run side by side, each on its own port, and so can drives of different features.
  Two drives of the same feature from this folder must never run at the same time: they share a
  browser session, and the second closes the browser of the first.

## Doctor

`aletha verify doctor` checks, and changes nothing:

- `uv` is on the `PATH`. Fix: install uv and add it to the `PATH`.
- `.venv/bin/python` and `.venv/bin/uvicorn` exist. Fix:
  `uv sync --frozen --no-install-workspace --no-build`, at the root of the repository.
- The environment matches `uv.lock` (the same command with `--check`). Fix: the same command
  without `--check`.

It does not check the browser: the first `open` of a drive reports a missing Playwright or
browser with the command that installs it.

## Drive

Run `aletha verify doctor` first, then `aletha verify drive <feature> [--record]`: the runner calls
`launch`, then the driver `drivers/<feature>.mjs`, then `stop()`, and prints the verdict. With
`--record` a pass is recorded beside the map and the map becomes `status: verified`.
`aletha verify list` prints the features and their status.

The drivers use `aletha drive web`, a headless Chromium, from the page a user starts on. Their
handles are roles with accessible names from `reference_app/static/index.html`, as
`aletha drive web snapshot` prints them (`role=button[name="Add"]`). They assert on the page's
accessibility snapshot, on computed styles where a feature is a matter of colour, and on an
empty error console. A drive takes from about 20 seconds (`health`) to about two minutes
(`dark-mode`), within the 300 seconds a run may take.

## Evidence

A drive's proof is its transcript, on standard output (every action with its output and exit code),
and with `--record` its run record `features/<feature>.run.json`, which is committed.
This repository has no `.aletha/policy.json`, so `aletha evidence run` is not available here.

A driver's screenshots go to `.aletha/.cache/drive/<session>/` at the root of the repository, one
folder per feature; the runner prints an `artifact:` line with the path of each before its
verdict. `todos` and `dark-mode` take screenshots, with fixed names that the next run replaces.
The line `.aletha/.cache/` in `.gitignore` keeps the folder out of git.

A proof meets this standard:

- it takes the real user path, not an internal setter or a test-only endpoint;
- it shows the action and the resulting state, not only the last screen;
- it checks side effects (here, what the browser stored, with a reload) beside what is visible;
- it uses a mock only where production has a boundary to an outside system; this app has none.

## Cleanup

The runner stops what `launch` started, removes its temp folders and closes the browser session
when a drive ends, however it ends. After a run killed with `kill -9`, run `aletha verify cleanup`:
it stops the process groups, closes the browser session and removes the temp folders that run
left, and nothing else.

A launch creates no state: the app has no data folder, and `-B` keeps Python from writing
`__pycache__` into the checkout. What stays is the evidence, `.aletha/.cache/drive/`: neither the
runner nor `aletha verify cleanup` removes it, and it grows by a few small files with every run.
Once nobody needs its files, a person removes it with `rm -r .aletha/.cache/drive`.

## Helpers

The map format and how to add a feature are in `features/README.md`.

- `browser(ctx)` in `app.mjs`, used by every driver: returns `web(label, args, expect = {})`, which
  runs `aletha drive web <args>` in the run's session. `args` is the action with its arguments
  (`["click", 'role=button[name="Add"]']`); `expect` is `{ exit, includes, excludes }`. It resolves
  to `{ code, out }`.
- `texts(ctx, out, role)` in `drivers/todos.mjs`: the text of each element with that role in the
  snapshot `out`, in order, `""` for one without text. It fails on a line it cannot read.
- `expectTexts(ctx, label, expected)` in `drivers/todos.mjs`: takes a snapshot and fails unless
  the texts of each role in `expected` (`{ listitem: ["Buy milk"], alert: [] }`) are exactly those.
- `expectMode(when, dark)` in `drivers/dark-mode.mjs`, inside `drive`: asserts the checkbox and
  the four CSS values of the dark (`true`) or light (`false`) page; `when` starts the labels.
- `reload()` in `drivers/dark-mode.mjs`, inside `drive`: counts to 1, reloads, and asserts that
  the count is 0 again.

A driver may import from `app.mjs` and Node's built-in modules only. Move a helper there when a
second driver needs it, and drive every feature with `--record` again: each record holds the hash
of `app.mjs`.
