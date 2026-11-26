---
name: verify-reference-app
description: Drives the web UI of the Aletha reference app (Vite + React, served by vite preview) in a headless Chromium through aletha verify, its counter, todo list and dark mode, and records screenshots as evidence. Use when verifying a change to the reference app's page, or capturing evidence that its counter, todos or dark mode still work.
---

# Verify reference-app

This skill keeps the contract of `aletha verify lint`; `aletha verify doctor`, `list` and `drive`
run it. It never prints its own verdict: the runner does.

The app is one page, titled "Aletha reference app": a Vite 8 + React 19 single-page app with no
server of its own, no sign-in and no data store besides the browser's `localStorage`. The package
manager is pnpm (`pnpm-lock.yaml`, `packageManager: pnpm@11.25.0`); every command below uses it.

## Launch

`launch(ctx)` in `app.mjs` serves the built app with the repository's own script:
`pnpm preview --host 127.0.0.1 --port 0` (`"preview": "vite preview"` in `package.json`), started
with `ctx.start` in the repository root. It serves `dist/`, the output of `pnpm build`, and never
builds: a stale or missing build is what `doctor` reports.

- Port: `--port 0` lets the system pick a free port; Vite prints it.
- Environment: only `NO_COLOR=1`. The runner sets `CI`, and with `CI` set Vite colours its
  output even when it writes to no terminal, which splits the address with colour codes.
  No variable is a secret; the app reads none.
- Ready line: `  ➜  Local:   http://127.0.0.1:<port>/`, matched by
  `/Local:\s+(http:\/\/127\.0\.0\.1:\d+\/)/`; the captured address is the run's URL. The page is
  static, so it is usable as soon as that line is printed. A start takes about a second; the
  `ready` timeout is 30 seconds and the whole run keeps the default 300 seconds.
- Origins: the page loads only from that one origin (no API, no CDN), so `open` needs no
  `--allow-origin`.
- Data: there is no server-side data and no data directory; `launch` creates none. The only state
  is the dark mode setting in the `localStorage` of the driver's browser, whose profile starts
  empty in every run.
- Side by side: two instances may run at once, each on its own port. Two drives of the same
  feature must never run at the same time: they share the browser session
  `verify-reference-app-<feature>`, and the second `open` closes the first one's browser.

## Doctor

`aletha verify doctor` runs `verify lint`, checks the exports of `app.mjs` and the drivers, then
`doctor(ctx)`, which only reads files:

- `node_modules/vite/bin/vite.js` is missing: the dependencies are not installed. Fix:
  `pnpm install --frozen-lockfile`.
- `dist/index.html` is missing: the app is not built. Fix: `pnpm build`.
- `dist/index.html` is older than a file under `src/` or than `index.html`, `vite.config.js`,
  `package.json` or `pnpm-lock.yaml`: the build is stale. Fix: `pnpm build`.

`doctor` does not check for the browser. The first `aletha drive web open` of a drive reports a
missing Playwright or Chromium with the command that installs it.

## Drive

Run `aletha verify doctor` first, then `aletha verify drive <feature> [--record]`: the runner calls
`launch`, then the driver `drivers/<feature>.mjs`, then `stop()`, and prints the verdict. With
`--record` a pass is recorded beside the map and the map becomes `status: verified`.
`aletha verify list` prints the features and their status.

The drivers use `aletha drive web` (a headless Chromium over Playwright) with the session
`ctx.session`, through one `web(label, args, expect)` function each. They open the launch's URL
and use only the roles and accessible names the page's snapshot prints, which come from
`src/App.jsx`: `role=button[name=/^Count: /]` (the counter, whose name holds its count),
`role=textbox[name="New todo"]` (labelled by `<label htmlFor="new-todo">`),
`role=button[name="Add"]`, `role=checkbox[name="Dark mode"]`, and `html` for the computed
background colour. The app has no test ids and no end-to-end tests. Nobody signs in: the app has
no accounts.

They assert each state before and after the action with `includes`/`excludes` on `snapshot`, the
order of the todos and the empty field by reading the snapshot's lines, the dark mode by the
exact output of `style html background-color`, and at the end that `console error` counts
`Errors: 0`.

## Evidence

Capture a drive as a proof with `aletha evidence run …`, for example
`aletha evidence run P1 "the todo list keeps the order of its todos" -- aletha verify drive todos`.

A drive's transcript is its standard output: each call with its label, command, output and exit
code, the launch's address shown as `<url>`. The screenshots go to the session's output directory
`.aletha/.cache/drive/verify-reference-app-<feature>/` at the top of this git repository (this
app's root), which the run's cleanup leaves in place: `counter-3.png` (counter, after three clicks),
`todos-two.png` (todos, with two todos listed) and `dark-mode-on.png` (dark mode, the dark page).
Each has a fixed `--name`, so the next run replaces it. The browser tool also leaves its own
files there: `cli.config.json`, `page-<time>.yml` files (four to five per drive) and
`console-<time>.log` files; the timestamped ones add up from run to run. `.gitignore` keeps
`.aletha/.cache/` out of git.

A proof drives the real user path, from the page a user opens, with clicks and keys, never an
internal setter or a test-only endpoint; it asserts the action and the resulting state, not only
the last screen; it checks a side effect beside what is visible where the feature has one (here
the dark mode setting kept in `localStorage`, shown by a reload); and it mocks nothing, since the
app talks to no outside system.

## Cleanup

The runner stops what `launch` started, removes its temp folders and closes the browser session
when a drive ends, however it ends; run `aletha verify cleanup` after a run that was killed.

A launch creates no state of its own: no data directory, no database, no file outside the
browser session; after a drive no `vite preview` and no browser of the run is left running. What
stays is the evidence: the output directory `.aletha/.cache/drive/verify-reference-app-<feature>/`
grows with every run (screenshots are replaced, the browser tool's `page-*.yml` and
`console-*.log` add up). Evidence is never removed by a run; once nobody needs its files, remove
it by hand with `rm -rf .aletha/.cache/drive`.

## Helpers

The map format and how to add a feature are in `features/README.md`.

- `app.mjs`: `doctor(ctx)` and `launch(ctx)`, called by the runner; `newestMtime(path)`, used by
  `doctor` to compare the build's age with its inputs.
- Each driver defines its own `web(label, args, expect)`, which calls
  `ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect })` and
  resolves to `{ code, out }`.
- `drivers/todos.mjs`: `items(out)`, the texts of the list's `listitem` lines in page order, and
  `expectItems(out, want, when)`, which fails the run unless the list is exactly `want`.
- `drivers/dark-mode.mjs`: `background(label, want)`, which fails the run unless
  `style html background-color` prints exactly `want`.
