---
name: verify-reference-app
description: Drives the web UI of the Aletha reference app (a Next.js 16 App Router page with a counter, a todo list and a dark-mode switch, plus the route handler /api/health) in a headless Chromium through aletha drive web, and records screenshots and transcripts as evidence. Use when verifying the app or capturing evidence for a change to it.
---

# Verify reference-app

This skill keeps the contract of `aletha verify lint`; `aletha verify doctor`, `list` and `drive`
run it. It never prints its own verdict: the runner does.

## Launch

`launch(ctx)` in `app.mjs` starts the built app with the repository's own `start` script,
`pnpm run start -H 127.0.0.1 -p 0` (`next start`, from `package.json`; pnpm is the package
manager `packageManager` and `pnpm-lock.yaml` name), in the repository root, through `ctx.start`.
It sets `NEXT_TELEMETRY_DISABLED=1` so that Next.js sends no telemetry; the app reads no other
variable, needs no secret and has no sign-in.

- The server listens on 127.0.0.1 at a port the system chooses (`-p 0`), so two instances can run
  side by side. Its output prints `- Local:         http://127.0.0.1:<port>` and then the ready
  line `✓ Ready in <n>ms`; `launch` waits for the ready line (`/Ready in \d+/`) and reads the
  address from the `Local:` line before it. pnpm 11 prints `Already up to date` and `Done in …`
  first (its check of the installed dependencies); that is not the ready line.
- A start takes well under a second (`Ready in 57ms` measured); the default 60 s for the ready
  line and 300 s for a run are ample.
- The build is not part of the launch: `dist/` (the `distDir` of `next.config.mjs`) must hold a
  current build, which `doctor` checks. Build with `NEXT_TELEMETRY_DISABLED=1 pnpm run build`.
- The app keeps no data on the server: the counter and the todos live in the page's memory, the
  dark-mode setting in the browser's `localStorage` under the key `dark-mode`. `launch` creates no
  data directory, and `next start` writes nothing into the checkout.
- The page loads from its own origin only; no `--allow-origin` is needed.
- Two instances of the app may run at once, but two drives of the same feature from this folder
  must never run at the same time: they share the browser session `verify-reference-app-<feature>-<hex>`,
  and the second `open` closes the browser of the first.

## Doctor

Run `aletha verify doctor`. Besides the lint of this folder and the exports of `app.mjs` and the
drivers, `doctor(ctx)` checks, without changing anything:

- that Next.js is installed (`node_modules/next/dist/bin/next`); fix: `pnpm install --frozen-lockfile`;
- that the app is built (`dist/BUILD_ID`); fix: `NEXT_TELEMETRY_DISABLED=1 pnpm run build`;
- that the build is current: no file or folder below `app/`, and none of `next.config.mjs`,
  `package.json` and `pnpm-lock.yaml`, is newer than `dist/BUILD_ID`; fix:
  `NEXT_TELEMETRY_DISABLED=1 pnpm run build`.

`doctor` does not check for the browser: the first `aletha drive web open` of a drive reports a
missing Playwright or Chromium with the command that installs it.

## Drive

Run `aletha verify doctor` first, then `aletha verify drive <feature> [--record]`: the runner calls
`launch`, then the driver `drivers/<feature>.mjs`, then `stop()`, and prints the verdict. With
`--record` a pass is recorded beside the map and the map becomes `status: verified`.
`aletha verify list` prints the features and their status.

The page drivers (`counter`, `todos`, `dark-mode`) open the launch's URL with
`aletha drive web open` in the run's session `ctx.session` and act like a user: clicks, `fill` into
the text field, `Enter`, `reload`. Their handles are roles and accessible names as
`aletha drive web snapshot` prints them, taken from `app/reference-app.jsx`:
`role=button[name=/^Count: /]` (its name holds the count), `role=textbox[name="New todo"]`,
`role=button[name="Add"]` and `role=checkbox[name="Dark mode"]`. The app has no test ids and no
end-to-end tests. They assert the snapshot before and after each action, the computed colours of
`html` with `aletha drive web style` for dark mode, and `Errors: 0` from `console error` at the
end. Nobody signs in: the app has no accounts.

The `health` driver opens no browser: it requests `/api/health` with `node` and `fetch` through
`ctx.run` and asserts status, content type and body.

## Evidence

Capture a drive as a proof with `aletha evidence run …`, for example
`aletha evidence run P1 "<claim>" -- aletha verify drive <feature>`.

A drive's transcript is on its standard output: each call with its label, command, output and
exit code, the launch's address shown as `<url>`. `aletha verify drive <feature> --record` writes
the run record `features/<feature>.run.json` after a pass. Files a page driver asks for go to the
session's output directory `.aletha/.cache/drive/<session>/` at the top of this repository, which
the run's cleanup leaves in place; `.gitignore` keeps `.aletha/.cache/` out of git. The browser
tool also leaves `cli.config.json` and timestamped `page-<time>.yml` and `console-<time>.log`
files there. Screenshots, each with a fixed name the next run replaces:

- `todos` takes `todos.png` with two todos listed;
- `dark-mode` takes `dark-mode.png` with dark mode on after a reload.

`counter` and `health` leave only the transcript (and `counter` the browser tool's files).

A proof drives the real user path, not an internal setter or a test-only endpoint; it shows the
action and the resulting state, not only the last screen; it checks side effects (here the
`dark-mode` value in `localStorage`, read back through a reload) beside what is visible; and it
mocks only where production already has a boundary to an outside system (this app has none).

## Cleanup

The runner stops what `launch` started, removes its temp folders and closes the browser session
when a drive ends, however it ends; run `aletha verify cleanup` after a run that was killed.

When the runner stops the server, the transcript's `## stop pnpm` shows
`[ELIFECYCLE] Command failed with exit code 143.` and `exit 143`: that is pnpm reporting the
SIGTERM the runner sent, not a failure, and the verdict line still says `ok`. After a drive no
`next start` and no browser of the session is left running. The `health` drive opens no browser
and leaves no output directory.

A launch creates no state of its own: no data directory, nothing in the checkout. The session's
output directory `.aletha/.cache/drive/` stays and grows with every run (the timestamped files of
the browser tool add up); remove it with `rm -rf .aletha/.cache/drive` once nobody needs its
files. Evidence is never removed by a run: neither the run records `features/*.run.json` nor the
screenshots.

## Helpers

The map format and how to add a feature are in `features/README.md`.

- `app.mjs`: `newest(path)`, the newest modification time of a file or folder tree, which
  `doctor` compares with `dist/BUILD_ID`. `doctor(ctx)` and `launch(ctx)` are the runner's entry
  points.
- `drivers/counter.mjs`, `drivers/todos.mjs`, `drivers/dark-mode.mjs`: each has its own
  `web(label, args, expect)`, which calls `ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect })`
  and resolves to `{ code, out }`.
- `drivers/todos.mjs`: `todoLines(out)`, the texts of the list items of a snapshot in order.
- `drivers/dark-mode.mjs`: `expectStyle(property, value)`, which reads one computed property of
  `html` and fails unless it is exactly `value`, and `waitForSnapshot(text)`, which takes
  snapshots for a fixed number of rounds until one holds `text`.

There is nothing shared between the drivers; each file stands alone.
