---
name: verify-reference-app
description: Drive the Aletha reference app in Chromium and capture its counter, todos and dark mode in snapshots and screenshots. Use when verifying the Solid web app or collecting evidence for a change to it.
---

# Verify reference-app

This skill keeps the contract of `aletha verify lint`; `aletha verify doctor`, `list` and `drive`
run it. It never prints its own verdict: the runner does.

## Launch

Run `pnpm install --frozen-lockfile` and `pnpm run build` first. `launch(ctx)` serves `dist/`
with `pnpm run preview --host 127.0.0.1 --port 0 --strictPort` (the `vite preview` script in
`package.json`). It needs no environment settings or secrets. Allow 60 seconds for the
`Local: http://127.0.0.1:<port>/` line. The driver opens that address; all assets are same-origin.
The first drive took 17 seconds including startup, opening the page, a snapshot and shutdown.

No accounts or seed data. Count and todos live in memory; the theme lives in local storage.
Each drive gets a clean browser profile and a free port. Run one drive at a time in this
checkout: Vite's `vite:command-lock` can reject a second preview even on a different port.
Concurrent drives of the same feature would also share a browser session name.

## Doctor

`aletha verify doctor` only reads. Restore missing source, configuration or package files from
git. For a missing install run `pnpm install --frozen-lockfile`. For missing build files or a
build older than its inputs run `pnpm run build`. Doctor does not check the browser: the first
`open` reports missing Playwright or Chromium with its install command.

## Drive

Run `aletha verify doctor` first, then `aletha verify drive <feature> [--record]`: the runner calls
`launch`, then the driver `drivers/<feature>.mjs`, then `stop()`, and prints the verdict. With
`--record` a pass is recorded beside the map and the map becomes `status: verified`.
`aletha verify list` prints the features and their status.

No sign-in. Use `aletha drive web snapshot` in the run's session for the roles and accessible
names in `src/App.jsx`. Drivers click buttons, submit the New todo form and toggle Dark mode.
Check the resulting count, list rows, validation alert and checkbox in snapshots. Read computed
colours on `html` and reload in the same session to check persistence.

## Evidence

With no Aletha policy here, keep the transcript from stdout and the recorded pass in
`features/<feature>.run.json`. The browser writes snapshots, logs and named screenshots to
`.aletha/.cache/drive/<session>/` at the git root, ignored by `.gitignore`. Each feature takes
screenshots; none records video.

Show the real actions and the resulting state, not just the final screen. Check side effects too
(reload for stored preferences). Never use internal setters or test endpoints; mock only at an
existing boundary to an outside system.

## Cleanup

The runner stops what `launch` started, removes its temp folders and closes the browser session
when a drive ends, however it ends; run `aletha verify cleanup` after a run that was killed.

This includes Ctrl-C and SIGTERM. After `kill -9`, cleanup stops the leftover process groups,
removes their temporary folders and closes the recorded session, not a browser opened by hand.
Preview creates no app data on disk. Neither cleanup removes evidence; timestamped files build
up between runs. When no longer needed, remove one session's files from the git root with
`rm -r .aletha/.cache/drive/<session>`.

## Helpers

The map format and how to add a feature are in `features/README.md`.

- `doctor(ctx)` checks files and uses `newer(path, built)` to compare input trees to the build.
- `launch(ctx)` returns the preview URL and the runner's stop function.
- Each `drive(ctx, app)` uses `web(label, args, expect = {})` for its session's browser actions.
- `checkTheme(dark, count)` in `dark-mode` checks the box, count, text and background colours.
- `checkForm(label, expected, invalid = false)` in `todos` checks the field, alert and ordered rows.
