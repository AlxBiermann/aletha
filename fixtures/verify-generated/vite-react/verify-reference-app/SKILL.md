---
name: verify-reference-app
description: Drives the Aletha reference app, a Vite and React web page with a counter, a todo list and a dark-mode setting, in a headless browser and records which features pass. Use when a change touches src/, index.html, the Vite configuration or the dependencies of this repository, when a feature of the page must be proved to work, or when a proof needs a screenshot of it.
---

# Verify reference-app

This skill keeps the contract of `aletha verify lint`; `aletha verify doctor`, `list` and `drive`
run it. It never prints its own verdict: the runner does.

## Launch

`launch` serves the built app with the repository's own `preview` script:
`pnpm run preview --host 127.0.0.1 --port 0` (`vite preview` on `dist/`). The options go without a
`--` in front: pnpm would hand it on and Vite would ignore the port. Build first with
`pnpm run build`; `launch` does not build, `doctor` says when it is needed.

- Ready line: `Local:   http://127.0.0.1:<port>/`. Vite prints it once it serves the build, and
  `launch` takes the address from it. With all three drives running at once, `counter` took 47
  seconds, `todos` 61 and `dark-mode` 123, start included, so the runner's limits (60 seconds for
  the ready line, 300 for a run) need no change.
- Environment: none is set, and the app reads none. There is no sign-in and no backend; the page
  loads from its own origin only.
- Data: the server keeps none. The page keeps the dark-mode setting in the browser's
  `localStorage` (key `dark-mode`), and every run has a new browser profile, so every drive
  starts from the default state. The todos and the count live in the page's memory.
- Side by side: port 0 takes a free port, so several instances may run at once, and different
  features may be driven at the same time. Never run two drives of the same feature from this
  folder at once: they share a browser session name, and the second closes the browser of the first.

## Doctor

`aletha verify doctor` lints this skill and then checks the checkout. It changes nothing. It
reports, each with its fix:

- `dependencies are not installed` and `node_modules was not installed from the current
  pnpm-lock.yaml`: run `pnpm install --frozen-lockfile`.
- `the app is not built` and `the build in dist is older than …`: run `pnpm run build`. The build
  counts as old when a file or folder of `src/` or `public/`, `index.html`, `vite.config.js`,
  `package.json`, `pnpm-lock.yaml` or an `.env` file Vite reads is newer than `dist/index.html`.

It does not check the browser: when Playwright or its Chromium is missing, the first `open` of a
drive fails with the command that installs it.

## Drive

Run `aletha verify doctor` first, then `aletha verify drive <feature> [--record]`: the runner calls
`launch`, then the driver `drivers/<feature>.mjs`, then `stop()`, and prints the verdict. With
`--record` a pass is recorded beside the map and the map becomes `status: verified`.
`aletha verify list` prints the features and their status.

The drivers use `aletha drive web`: a headless Chromium with an empty profile. They find elements
by role and accessible name as `aletha drive web snapshot` prints them (`button "Add"`,
`textbox "New todo"`, `checkbox "Dark mode"`); these come from the labels and texts in
`src/App.jsx`, which has no test ids. They assert on snapshots, on computed colours of `html` and
on an empty error console.

After a change in `src/`, build again before the drive; otherwise `doctor` stops it.

## Evidence

A drive prints its transcript on standard output: every call with its label, output and exit code.
With `--record` a pass also leaves `features/<feature>.run.json`. This repository has no
`.aletha/policy.json`, so `aletha evidence` has nothing to attach to here: the transcript and the
run record are the proof.

Each driver saves screenshots under fixed names, which the next run replaces, in
`.aletha/.cache/drive/<session>/` at the top of the repository; the transcript prints each path in
an `artifact: screenshot` line. They stay after the run. The browser tool leaves small `page-*.yml`
and `console-*.log` files beside them. `.gitignore` keeps `.aletha/.cache/` out of git.

A proof shows the real user path (clicks and keys on the page, no internal setter), the action and
the state it led to, not only the last screen, and side effects beside what is visible: here, that
the stored setting survives a reload. The app talks to no outside system, so nothing is mocked.

## Cleanup

The runner stops what `launch` started, removes its temp folders and closes the browser session
when a drive ends, however it ends; run `aletha verify cleanup` after a run that was killed: it
stops the process groups, closes the browser session and removes the temp folders that run left,
and nothing else.

A launch creates no state in the checkout and none outside it. `pnpm run build` writes `dist/`,
which the next build replaces.

Neither the runner nor `aletha verify cleanup` removes evidence: `.aletha/.cache/drive/` grows with
every run. Once nobody needs its files, remove it with `rm -r .aletha/.cache/drive`.

## Helpers

`app.mjs` exports, beside `doctor(ctx)` and `launch(ctx)`:

- `browser(ctx)`: returns `web(label, args, expect = {})`, which runs `aletha drive web` with the
  array `args` in the run's session and resolves to `{ code, out }`. `expect` takes `exit`,
  `includes` and `excludes`.
- `rendered(web, label, expect)`: for after an `open` or a `reload`. Takes up to 20 snapshots until
  the app's heading is there, then asserts `expect` on a new snapshot labelled `label` and resolves
  to it.

The map format and how to add a feature are in `features/README.md`.
