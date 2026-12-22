---
name: verify-reference-app
description: Launches the Aletha reference app (the Go web server in cmd/web and the page it serves) and drives its counter, todo list, dark mode and health route the way a user does, leaving a transcript, screenshots and run records as proof. Use when a change touches cmd/web or internal, when verifying that the app still works in a browser, or when evidence of its behaviour is needed.
---

# Verify reference-app

This skill keeps the contract of `aletha verify lint`; `aletha verify doctor`, `list` and `drive`
run it. It never prints its own verdict: the runner does.

## Launch

`launch` runs `go run -mod=readonly ./cmd/web -addr 127.0.0.1:0` at the repository's root, the command
the repository's own `smoke.mjs` uses. `go run` compiles the current source each time, page files
included (they are embedded in the binary), so there is no build to make or to keep fresh. Port 0
takes a free port.

- Ready line: `reference-web listening on http://127.0.0.1:<port>`, printed once the port is bound.
  `launch` takes the URL from it. The server has no migrations and nothing to load.
- Time: under a second with a warm Go build cache. The first start on a machine compiles the
  standard library too (measured: 15 seconds with an empty cache); `launch` waits up to 180 seconds.
- Environment: the app reads no environment variable, and `launch` sets none. There is no sign-in
  and no secret.
- Data: the server keeps none, so there is no data directory. Todos and the count live in the page's
  memory, the dark mode setting in the browser's `localStorage`; every drive opens a browser with an
  empty profile.
- Side by side: any number of instances may run at once, each on its own port. Two drives of the same
  feature from this folder must not run at the same time, because they share one browser session name.
- The page loads everything from its own origin, so `open` needs no `--allow-origin`.

## Doctor

`aletha verify doctor` lints this skill and then runs `doctor` of `app.mjs`, which only reads. It lists
the packages of `./cmd/web` with `go list` (downloads switched off) and looks for the three page files.
What it can report, and the fix:

- `go does not run`, or `requires go >=`: install the Go version the `go` line of `go.mod` names.
- a module or toolchain that is not downloaded: `go mod download`. The app itself imports only the
  standard library; the modules in `go.mod` belong to the linter `golangci-lint`.
- `go cannot load ./cmd/web`: the message names the file and line, for example
  `pattern static: no matching files found` when `internal/web/static` is gone. Repair or restore it.
- `internal/web/static/<file> is missing`: `git restore` that file. After a deliberate rename, change
  the list `PAGE` in `app.mjs`.

It does not compile: a compile error shows in the start block of a drive. It does not check the browser
either: when Playwright or its Chromium is missing, the first `open` of a drive says so and names the
command that installs it.

## Drive

Run `aletha verify doctor` first, then `aletha verify drive <feature> [--record]`: the runner calls
`launch`, then the driver `drivers/<feature>.mjs`, then `stop()`, and prints the verdict. With
`--record` a pass is recorded beside the map and the map becomes `status: verified`.
`aletha verify list` prints the features and their status.

The page's features are driven with `aletha drive web` in a headless Chromium. Handles are roles with
their accessible names as `aletha drive web snapshot` prints them, for example
`role=textbox[name="New todo"]`; the names come from `internal/web/static/index.html`. Colours are read
from the `html` element, where `styles.css` sets them. The health route has no page and is requested
over HTTP. No account is needed.

## Evidence

A drive leaves:

- its transcript on standard output: every step with its label, command, output and exit code. Nothing
  stores it; redirect it to a file when it has to be kept;
- with `--record`, the run record `features/<feature>.run.json` in this folder, which is committed;
- screenshots in `.aletha/.cache/drive/<session>/` at the repository's root, where `<session>` is
  `verify-reference-app-<feature>-<8 hex>`: `counter`, `todos-listed` and `todos-refused`, `dark-mode`.
  The transcript prints the path of each as `artifact: screenshot`. A later drive replaces them. The
  browser tool's own small files (`page-*.yml`, `console-*.log`, `cli.config.json`) lie beside them.
  The line `.aletha/.cache/` of `.gitignore` keeps the folder out of git. `health` opens no browser and
  leaves no files.

This repository has no `.aletha/policy.json`, so `aletha evidence run` refuses to capture here: the
proof of a change is the transcript and the run record.

A proof shows the real user path (the clicks and keys of a user, not a call into `app.js` or a value
written into `localStorage` by the driver), the action and the state it produced rather than only the
last screen, and side effects beside what is visible (the dark mode setting is proved by a reload). A
mock is allowed only where production has a boundary to an outside system; this app has none.

## Cleanup

The runner stops what `launch` started, removes its temp folders and closes the browser session
when a drive ends, however it ends, also on Ctrl-C. After a run killed with `kill -9`, run
`aletha verify cleanup`: it stops the process groups, closes the browser session and removes the temp
folders that run left, and nothing else.

A launch creates no state in the repository; the compiled program goes to Go's own build cache. The
server is a child of `go run` and its process is called `web`: look for it with
`pgrep -fl 'web -addr 127.0.0.1:0'`, because its command line does not hold the repository's path.
`pgrep -fl "$(pwd -P)"` at the repository's root lists the browser session (`cliDaemon.js`). After a
drive neither command prints anything of that run.

Neither the runner nor `aletha verify cleanup` removes evidence: `.aletha/.cache/drive/` stays and grows
with every drive. Once nobody needs its files, remove it with `rm -r .aletha/.cache/drive`.

## Helpers

The map format and how to add a feature are in `features/README.md`.

- `browser(ctx)` in `app.mjs` returns `web(label, args, expect)`: one `aletha drive web` call with the
  arguments `args` in the run's session. `expect` is optional: `{ exit, includes, excludes }`. It
  resolves to `{ code, out }`. For a call that needs `--` before its arguments, use `ctx.aletha`.
