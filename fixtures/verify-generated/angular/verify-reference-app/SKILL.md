---
name: verify-reference-app
description: Drive the Aletha reference app in Chromium and check its counter, todos and colour setting. Use when verifying the web app or recording evidence for a change.
---

# Verify the reference app

## Launch

Use Node 24.15 or later in the 24 series and pnpm 11.25.0. Run
`pnpm install --frozen-lockfile --ignore-scripts`, then `NG_CLI_ANALYTICS=false pnpm run build`
(the package's `ng build`, with analytics off as in `smoke.mjs`). Angular has no preview script.
`launch` checks the build and runs `node --input-type=module -e` with the static server in
`app.mjs` from `dist/browser`. It prints `http://127.0.0.1:<port>` as soon as it binds port 0.
The first drive took about three seconds including opening Chromium, checking the controls and
closing the session. All resources come from that origin.

Each drive gets a clean browser profile. Count and todos live in memory; the theme lives in
local storage. No login, seeds, secrets or migrations. Different features may share a build;
never drive the same feature twice concurrently because the session name is shared.

## Doctor

`aletha verify doctor` reads only. Restore missing source, configuration or package files from
git. For missing dependencies run the install above. For missing browser output or inputs newer
than the index or its bundles, rebuild as above. The first `open`, not doctor, reports a missing
Playwright or Chromium and gives the install command.

## Drive

Run `aletha verify doctor` first, then `aletha verify drive <feature> [--record]`: the runner calls
`launch`, then the driver `drivers/<feature>.mjs`, then `stop()`, and prints the verdict. With
`--record` a pass is recorded beside the map and the map becomes `status: verified`.
`aletha verify list` prints the features and their status.

Use `aletha drive web` roles and accessible names from the opening snapshot. Check the count
on the button, the ordered rows and validation alert under Todos, and the theme on `html`.

## Evidence

Keep the transcript and `features/<feature>.run.json` for a recorded pass. This checkout has no
Aletha policy. With a policy, ticket branch and fetched `origin/main`, capture a drive with
`aletha evidence run P1 "<claim>" -- aletha verify drive <feature>`, then register its files with
`aletha evidence artifacts P1`. Use a fixed `--name` for every capture.

Show the real actions and resulting state, not just a final screen or an internal setter. Check
side effects too, such as the theme on reload. Mock only at a production boundary to an outside
system. Browser files stay under `.aletha/.cache/drive/<session>/`, ignored by `.gitignore`.
The theme driver saves `dark-mode.png` after reloading in dark mode. No driver records video.

## Cleanup

The runner stops what `launch` started, removes its temp folders and closes the browser session
when a drive ends, however it ends; run `aletha verify cleanup` after a run that was killed.
That stops only recorded process groups and sessions and removes their temporary directories,
not manual sessions. Neither removes evidence. Timestamped browser files accumulate; when nobody
needs them, run `rm -r .aletha/.cache/drive/<session>` for that session. The build remains.

## Helpers

The map format and how to add a feature are in `features/README.md`.
`doctor(ctx)` uses `file(name)` for root-relative metadata and `newest(path)` for recursive
modification times. `launch(ctx)` returns the server URL and stop handle.
Each driver's `web(label, args, expect = {})` runs a browser action in the current session.
In dark mode, `theme(dark)` checks the toggle and both colours. In todos, `rows(expected)`
compares the ordered list and checks that the field and warning have cleared.
