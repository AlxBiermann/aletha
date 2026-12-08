---
name: verify-reference-app
description: Drives the Aletha reference app, a Next.js web page with a counter, a todo list and a dark-mode setting plus the route handler /api/health, in a headless browser and over HTTP, and records which features pass. Use when verifying the reference app, or proving a change to its pages, styles or route handler.
---

# Verify reference-app

This skill keeps the contract of `aletha verify lint`; `aletha verify doctor`, `list` and `drive`
run it. It never prints its own verdict: the runner does.

## Launch

`launch(ctx)` in `app.mjs` starts the built app with the repository's own `start` script, which is
`next start` (Next.js 16.4.6, pnpm 11.25 as `packageManager` and `pnpm-lock.yaml` name):
`pnpm run start -H 127.0.0.1 -p 0`, with `NEXT_TELEMETRY_DISABLED=1` in its environment so no run
sends Next.js telemetry. `-H 127.0.0.1` keeps the server on the loopback interface; `-p 0` lets the
system choose a free port. The server prints its address on a line `- Local: http://127.0.0.1:<port>`
and then the ready line `✓ Ready in <n>ms`; `launch` waits for the ready line (`/Ready in \d+/`)
and reads the address from the lines before it. The start took well under a second (`Ready in`
56 to 90 ms measured); a run has the runner's default 300 seconds. The start block of a transcript
also holds pnpm's own lines (`Already up to date`, `Done in … using pnpm v11.25.0`), and the stop
block of every passing run ended with `[ELIFECYCLE] Command failed with exit code 143.` and
`exit 143`: the server stopped by SIGTERM, no failure.

`launch` does not build: the build (`next build` into `dist/`, the `distDir` of
`next.config.mjs`) is `NEXT_TELEMETRY_DISABLED=1 pnpm run build`, run once by hand before driving
and again after a change to its inputs; `doctor` refuses a missing or outdated build. The app
keeps no data on the server and `next start` writes nothing into the checkout; the dark-mode
setting lives in the browser's `localStorage`, which each drive's fresh browser profile starts
empty. The page loads only from its own origin.

Two instances may run side by side (each gets its own port), but two drives of the same feature
never run at the same time: they share one browser session name, and the second `open` closes the
browser of the first.

## Doctor

`aletha verify doctor` runs the lint of this folder, checks the exports of `app.mjs` and the
drivers, then `doctor(ctx)`, which only reads:

- `node_modules/next` is installed; otherwise run `pnpm install --frozen-lockfile`.
- `dist/BUILD_ID` exists; otherwise run `NEXT_TELEMETRY_DISABLED=1 pnpm run build`.
- no file or folder below `app/`, and none of `next.config.mjs`, `package.json` and
  `pnpm-lock.yaml`, is newer than `dist/BUILD_ID`; otherwise the build is outdated: run
  `NEXT_TELEMETRY_DISABLED=1 pnpm run build`.

`doctor` does not check for the browser: the first `open` of a drive reports a missing
Playwright or browser with the command that installs it.

## Drive

Run `aletha verify doctor` first, then `aletha verify drive <feature> [--record]`: the runner calls
`launch`, then the driver `drivers/<feature>.mjs`, then `stop()`, and prints the verdict. With
`--record` a pass is recorded beside the map and the map becomes `status: verified`.
`aletha verify list` prints the features and their status.

The page's drivers use `aletha drive web` in a headless Chromium with an empty profile, one
session per run (`ctx.session`). Their handles are roles and accessible names as
`aletha drive web snapshot` prints them (`button "Add"`, `textbox "New todo"`,
`checkbox "Dark mode"`, the counter as `role=button[name=/^Count: /]`); the app has no test ids
and no end-to-end tests of its own. Nobody signs in: the app has no accounts. The drivers assert
the page's state with `includes`/`excludes` on snapshots, computed colours with `style html …`,
and that the console logged no error. The route handler's driver needs no browser: it requests
`/api/health` with Node's `fetch` through `ctx.run` and asserts status, content type and body.

## Evidence

A drive's proof is its transcript on standard output (each call with its label, command, output
and exit code, the address shown as `<url>`) and, after `--record`, its run record
`features/<feature>.run.json`. This repository has no `.aletha/policy.json`, so neither
`aletha evidence run` nor `aletha evidence artifacts` is used here.

Files a driver asks for go to the session's output directory
`.aletha/.cache/drive/<session>/` at the top of this repository, which the run's cleanup leaves in
place: the browser tool's own small files (`cli.config.json`, `page-<time>.yml`,
`console-<time>.log`) and the screenshots the drivers take with a fixed `--name`:
`dark-mode` takes `dark-mode-on.png`. `.aletha/.cache/` is kept out of git by the line
`.aletha/.cache/` in `.gitignore` (as `git check-ignore -v .aletha/.cache/probe` names it).

A proof meets this standard: the real user path (clicks and keys on the page a user opens, not an
internal setter or a test-only endpoint); the action and the resulting state, not only the last
screen; side effects (here: the setting stored in the browser, asserted over a reload) checked
beside what is visible; a mock only where production already has a boundary to an outside
system (there is none here).

## Cleanup

The runner stops what `launch` started (the `pnpm run start` process group) and removes its temp
folders when a drive ends, however it ends. A run that was killed leaves its process group:
`aletha verify cleanup` stops the process groups and removes the temp folders that killed runs
left, and nothing else. A killed run also leaves its browser session open (Playwright's session
process and its `chrome-headless-shell`), until `aletha drive web close --session <session>` with
the name the transcript shows, or the next drive of that feature, whose `open` closes it.

`launch` creates no state of its own: no data directory, nothing written into the checkout.
Neither the runner nor `aletha verify cleanup` removes evidence: the output directory
`.aletha/.cache/drive/` stays and grows with every run (the timestamped files of the browser tool
add up). Once nobody needs its files, remove it with `rm -rf .aletha/.cache/drive` at the top of
the repository.

## Helpers

The map format and how to add a feature are in `features/README.md`.

`app.mjs` exports `doctor(ctx)` and `launch(ctx)` and has one internal helper, `newest(path)`: the
newest modification time of `path` and of every file and folder below it, which `doctor` compares
with `dist/BUILD_ID`. The drivers import nothing and share no code; each defines its own:

- `counter.mjs`, `todos.mjs`, `dark-mode.mjs`: `web(label, args, expect = {})`, which runs
  `aletha drive web <args…> --session <ctx.session>` through `ctx.aletha` with
  `{ label, ...expect }` and resolves to `{ code, out }`.
- `todos.mjs`: `items(out)`, the texts of the `listitem` lines of a snapshot in their order;
  `field(out)`, the text in the field "New todo" (`""` when empty; fails when the snapshot has no
  such field); `expectItems(out, expected, what)`, which fails with `ctx.fail` unless `items(out)`
  equals `expected`, naming `what` in the message.
- `dark-mode.mjs`: `colours(name, state)`, which reads `style html <property>` for each
  property of `state` (`LIGHT` or `DARK`, each `background-color` and `color`) and fails unless
  the trimmed value equals it; `name` goes into the labels and the message.
- `health.mjs`: `request(method, expect)`, which runs Node's `fetch` of `<url>/api/health` with
  `method` through `ctx.run` and prints `<status> <content type> <body as JSON>`.
