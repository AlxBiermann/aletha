---
name: verify-reference-app
description: Drive the Aletha reference app in Chromium and record what a user sees in its Vue web UI. Use when checking the counter, todos or dark mode, or gathering evidence for a change to them.
---

# Verify reference-app

This skill keeps the contract of `aletha verify lint`; `aletha verify doctor`, `list` and `drive`
run it. It never prints its own verdict: the runner does.

## Launch

Run `pnpm install --frozen-lockfile` and `pnpm run build` in the app root. The runner uses
the `preview` script in `package.json`: `pnpm run preview --host 127.0.0.1 --port 0`.
Vite serves `dist/` at the address in `Local: http://127.0.0.1:<port>/`. The first preview,
open and snapshot took 3–9 seconds here; allow 60 seconds for the ready line. The page
loads only from this origin. No environment settings, secrets, login or seeds are needed.
Count and todos live in memory; dark mode uses local storage in a fresh browser profile.
Run one drive at a time per checkout: Vite locks the project even on a free port, and drives
of the same feature also share a session name.

## Doctor

`aletha verify doctor` reads the install markers for pnpm, Vite, Vue and its Vite plugin.
Restore `pnpm-workspace.yaml` if missing. If settings changed or dependencies are missing,
run `pnpm install --frozen-lockfile --config.optimistic-repeat-install=false`. A plain repeat
install can skip repairing a missing link or refreshing the install marker.
Restore any missing build input and run `pnpm run build` if the built HTML or one of its
assets is missing, or if `index.html`, `src/` (including directories), `vite.config.js`,
the manifest or the lockfile is newer than the build.
Doctor does not install or start anything. The first browser `open`, not doctor, reports a
missing Playwright or Chromium and gives the install command.

## Drive

Run `aletha verify doctor` first, then `aletha verify drive <feature> [--record]`: the runner calls
`launch`, then the driver `drivers/<feature>.mjs`, then `stop()`, and prints the verdict. With
`--record` a pass is recorded beside the map and the map becomes `status: verified`.
`aletha verify list` prints the features and their status.

The drivers use `aletha drive web` without signing in. Take roles and names from `snapshot`
after `open`. Check the Count button label, the rows and alert in Todos, and the Dark mode
checkbox and computed colours on `html`. Use `reload` in the same session to check which
state survives.

## Evidence

Use the transcript and `features/<feature>.run.json` from a recorded pass. Show the real
actions and resulting state, including side effects such as preferences after reload. Never
substitute a setter or a test endpoint. Mock only at an existing external service boundary.

In a repository with `.aletha/policy.json`, on a ticket branch `<branchPrefix><N>-…` with
`origin/main` fetched, capture the ticket's criterion (here P1) and register fixed-name files:
`aletha evidence run P1 "<claim>" -- aletha verify drive <feature>`, then `aletha evidence artifacts P1`.
Look for `artifact:` lines before the verdict. The browser writes to
`.aletha/.cache/drive/<session>/` at the Git root, ignored by `.gitignore`. Todos takes
`todos.png` and dark mode takes `dark.png` and `light.png` after reloading each palette.
The counter needs no screenshot. No driver records video.

## Cleanup

The runner stops what `launch` started, removes its temp folders and closes the browser session
when a drive ends, however it ends; run `aletha verify cleanup` after a run that was killed.

This includes interrupts. After `kill -9`, cleanup stops only the recorded process groups,
removes their temporary folders and closes the recorded session, never a manual one. Preview
leaves the build intact. Neither cleanup nor the runner removes browser evidence. Logs and
snapshots accumulate; once no longer needed, remove just the session's output with
`rm -r .aletha/.cache/drive/<session>/` at the Git root, substituting its name.

## Helpers

The map format and how to add a feature are in `features/README.md`.

- `doctor(ctx)` checks the install and build using `modified(path)` for modification times.
- `launch(ctx)` returns the preview URL and stop handle.
- `drive(ctx, app)` uses `web(label, args, expect = {})` to run a labelled action in `ctx.session`.
- `checkTheme(dark)` checks the checkbox, colours and reset count in dark mode or light mode.
- `checkList(rows, invalid = false)` compares ordered rows and checks the alert or cleared field.
