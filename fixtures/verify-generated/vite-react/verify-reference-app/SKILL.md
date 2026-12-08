---
name: verify-reference-app
description: Launches the built "Aletha reference app" (a Vite + React single page with a counter, a todo list and a dark mode switch) with Vite's preview server, drives its features in a headless Chromium through aletha drive web, and records screenshots as evidence. Use when verifying the app or capturing evidence for a change to it, after a change to src/, index.html or the Vite configuration.
---

# Verify reference-app

This skill keeps the contract of `aletha verify lint`; `aletha verify doctor`, `list` and `drive`
run it. It never prints its own verdict: the runner does.

## Launch

`launch(ctx)` in `app.mjs` starts the built app with the repository's own `preview` script:
`pnpm preview --host 127.0.0.1 --port 0 --strictPort` in the repository root (`vite preview`,
from `package.json`; pnpm 11, as the `packageManager` field and `pnpm-lock.yaml` name). It serves
`dist/`, which `pnpm build` (`vite build`) writes; launch does not build, `doctor` refuses a
missing or outdated build. Write the options without a `--` after `preview`: pnpm passes a `--`
on to vite, which then ignores `--host` and `--port` and listens on `localhost:4173`.

- Environment: none. The app reads no environment variable, has no account and no secret.
- Port: `--port 0` lets the system pick a free port, so two instances (and two drives of different
  features) may run side by side. Two drives of the same feature never run at the same time: they
  share the browser session `verify-reference-app-<feature>`, and the second `open` closes the
  browser of the first.
- Ready line: `  ➜  Local:   http://127.0.0.1:<port>/`, matched by
  `/Local:\s+(http:\/\/127\.0\.0\.1:\d+\/)/`; the captured address is the `url` the drivers open.
  The preview server serves static files only, so the app is usable once that line is printed.
  `ctx.start` waits up to 30 seconds for it; a start takes about a second.
- Data: none on disk. The count and the todos live in React state in the page; the dark mode
  setting lives in the browser's `localStorage` (key `dark-mode`) of the session's fresh
  profile. Every drive starts from an empty page.
- Origins: the page loads only from the preview server's own origin; no `--allow-origin` is needed.

## Doctor

`aletha verify doctor` runs the lint of this folder, checks the exports of `app.mjs` and the
drivers, then `doctor(ctx)`, which only reads:

- `node_modules/vite/bin/vite.js` exists, else: `dependencies are not installed …; run pnpm install --frozen-lockfile`.
- `dist/index.html` exists, else: `the app is not built …; run pnpm build`.
- `dist/index.html` is not older than any file of `src/`, `index.html`, `vite.config.js`,
  `package.json` or `pnpm-lock.yaml`, else: `the build in dist/ is older than <file>; run pnpm build`.

`doctor` does not check for the browser: the first `aletha drive web open` of a drive reports a
missing Playwright or Chromium with the command that installs it.

## Drive

Run `aletha verify doctor` first, then `aletha verify drive <feature> [--record]`: the runner calls
`launch`, then the driver `drivers/<feature>.mjs`, then `stop()`, and prints the verdict. With
`--record` a pass is recorded beside the map and the map becomes `status: verified`.
`aletha verify list` prints the features and their status.

The drivers drive the page with `aletha drive web` (headless Chromium, empty profile, no sign-in:
the app has no accounts) in the run's session `ctx.session`, starting with `open` on the launch's
`url`. Their handles are roles and accessible names as `aletha drive web snapshot` prints them:
`role=button[name=/^Count: /]` (the counter, whose name changes with each click),
`role=textbox[name="New todo"]`, `role=button[name="Add"]`, `role=checkbox[name="Dark mode"]`,
and the region `Todos`; the app has no test ids and no tests of its own. They assert the state
before and after each action with `includes`/`excludes` on snapshots, read the list items and the
field's text out of the snapshot where order or emptiness matters, compare the computed colours of
`html` from `style`, use `reload` for what must survive the next load, and end with `console error`
asserting `Errors: 0`. Features: `counter`, `todos`, `dark-mode`.

## Evidence

A drive's proof is its transcript on standard output and, after `--record`, its run record
`features/<feature>.run.json`. This repository has no `.aletha/policy.json`, so neither
`aletha evidence run` nor `aletha evidence artifacts` is used here.

Besides the transcript on standard output, each drive leaves its files in the session's output
directory `.aletha/.cache/drive/verify-reference-app-<feature>/` at the top of this git
repository, which the run's cleanup leaves in place: the screenshots `counter-3.png`,
`todos-two.png` and `dark-mode-on.png` (fixed names, replaced by the next run), and the browser
tool's own small files (`cli.config.json`, `page-<time>.yml`, `console-<time>.log`). `.gitignore`
keeps `.aletha/.cache/` out of git. A pass with `--record` also writes `features/<feature>.run.json`,
which is committed.

A proof drives the real user path: clicks and keys on the page a user opens, never an internal
setter or a test-only endpoint; it asserts the action and the resulting state, not only the last
screen; it checks a side effect beside what is visible (here the only one is the `localStorage`
setting of dark mode, checked by a `reload`); and it mocks nothing, since the app has no boundary
to an outside system.

## Cleanup

The runner stops what `launch` started, removes its temp folders and closes the browser session
when a drive ends, however it ends; run `aletha verify cleanup` after a run that was killed.

A launch creates no state on disk: the preview server only reads `dist/`, and the browser profile
is the session's own. What stays is the output directory `.aletha/.cache/drive/`, which grows with
every run (the timestamped `page-*.yml` and `console-*.log` add up). It is evidence and no run
removes it; once nobody needs its files, remove it by hand with `rm -rf .aletha/.cache/drive`.

## Helpers

The map format and how to add a feature are in `features/README.md`.

There is no shared helper module. `app.mjs` has `newestMtime(path)`, which `doctor` uses to compare
the build with its inputs. Each driver defines `web(label, args, expect)`, which calls
`ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect })`;
`drivers/todos.mjs` adds `listItems(out)` (the `listitem` texts of a snapshot, in order),
`fieldText(ctx, out)` (the text in `New todo`) and `expectItems(ctx, out, expected)`;
`drivers/dark-mode.mjs` adds `expectMode(name, checked, colours)` (checkbox state and the computed
`background-color` and `color` of `html`).
