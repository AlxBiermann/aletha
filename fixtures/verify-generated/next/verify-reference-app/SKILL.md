---
name: verify-reference-app
description: Launches the built Aletha reference app (a Next.js web page with a counter, a todo list and a dark mode, plus the route /api/health) and drives its features in a headless browser. Use when a change touches app/, next.config.mjs or the dependencies, when a feature of the app must be shown to work, or when a proof of its behaviour is needed.
---

# Verify reference-app

This skill keeps the contract of `aletha verify lint`; `aletha verify doctor`, `list` and `drive`
run it. It never prints its own verdict: the runner does.

## Launch

`launch` runs the repository's own `start` script, `next start`, on the build in `dist/` (the
`distDir` of `next.config.mjs`): `pnpm run start -H 127.0.0.1 -p 0`. It does not build; `doctor`
says when a build is needed.

- Environment: `NEXT_TELEMETRY_DISABLED=1`, so that Next.js sends no telemetry. The app itself
  reads no variable and needs no secret and no account.
- Ready: the line `✓ Ready in <n>ms`. The address stands on an earlier line, `- Local: <address>`,
  where `launch` reads it. The start takes about a second. A whole drive took 3 seconds
  (`health-route`) to 47 seconds (`dark-mode`), and once 2 minutes; the runner's limits of 60
  seconds for the start and 300 for the run are enough.
- Data: none on the server. Todos and the count live in the page's memory, the dark mode setting
  in the browser's `localStorage`; every run gets a new, empty browser profile.
- Origins: the page loads only from its own address.
- Side by side: port 0 gives every server a free port, so instances do not collide, and drives of
  different features may run at once. Never run two drives of the same feature from one folder
  at the same time: they share one browser session, and the second closes the first one's browser.

Do not drive `next dev`: it adds its own button and console messages to the page.

## Doctor

`aletha verify doctor` checks this folder with the lint, then the checkout. It changes nothing and
stops at the first thing missing:

| It reports                                                        | Fix                                        |
| ----------------------------------------------------------------- | ------------------------------------------ |
| `the dependencies are not installed`                              | `pnpm install --frozen-lockfile`           |
| `node_modules was not installed from the current pnpm-lock.yaml`  | `pnpm install --frozen-lockfile`           |
| `the app is not built (no dist/BUILD_ID)`                         | `NEXT_TELEMETRY_DISABLED=1 pnpm run build` |
| `the build in dist/ is older than` and the changed file or folder | `NEXT_TELEMETRY_DISABLED=1 pnpm run build` |

The build counts as old when anything in `BUILD_INPUTS` of `app.mjs` is newer than
`dist/BUILD_ID`: `app/`, `public/`, `next.config.mjs`, `jsconfig.json`, the `.env` files,
`package.json`, `pnpm-lock.yaml`. A new source folder beside `app/` must be added there.

`doctor` does not look for the browser: when Playwright or its Chromium is missing, the first
`open` of a drive fails and names the command that installs it.

## Drive

Run `aletha verify doctor` first, then `aletha verify drive <feature> [--record]`: the runner calls
`launch`, then the driver `drivers/<feature>.mjs`, then `stop()`, and prints the verdict. With
`--record` a pass is recorded beside the map and the map becomes `status: verified`.
`aletha verify list` prints the features and their status.

The drivers of the page use `aletha drive web`, a headless Chromium. Their handles are roles with
accessible names, as `aletha drive web snapshot` prints them (`role=button[name="Add"]`); the app
has no test ids. They assert on snapshots, on computed styles where a feature is about colours,
and at the end that the console holds no error. Nobody signs in. The driver of the route handler
needs no browser: it sends HTTP requests with Node's `fetch`.

After a change to `app/`, build again before driving; `doctor` refuses the old build.

## Evidence

A drive prints its transcript on standard output: every call with its label, command, output and
exit code, the address shown as `<url>`. With `--record` a pass also leaves
`features/<feature>.run.json`. This repository has no `.aletha/policy.json`, so those two are the
proof of a drive; `aletha evidence run` is refused without that file.

The drivers of the page also save screenshots, under fixed names a later run replaces, in
`.aletha/.cache/drive/<session>/` at the top of the repository (`<session>` is
`verify-reference-app-<feature>-<8 hex>`). The runner prints an `artifact: screenshot` line with
the path of each before its verdict. `.gitignore` keeps `.aletha/.cache/` out of git. The route
handler's driver leaves only its transcript.

Once the repository has a policy, capture a drive as a proof, then register the files it wrote:
`aletha evidence run P1 "<claim>" -- aletha verify drive <feature>`, then `aletha evidence artifacts P1`.
`P1` is the id of the ticket's proof criterion; it needs a ticket branch and `origin/main` fetched.

A proof shows the real user path (clicks and keys, no internal setter, no test-only endpoint), the
action and the state it leads to, and side effects beside what is visible (here: the setting that
is still there after a reload). A mock stands only where production has a boundary to an outside
system; this app has none.

## Cleanup

The runner stops what `launch` started, removes its temp folders and closes the browser session
when a drive ends, however it ends; run `aletha verify cleanup` after a run that was killed with
`kill -9`: it stops the process groups, closes the browser session and removes the temp folders
that run left, and nothing else.

A launch creates no state in the checkout. The stop block of a passing run ends with
`[ELIFECYCLE] Command failed with exit code 143.`: the server was stopped by SIGTERM, no failure.

Neither the runner nor `aletha verify cleanup` removes evidence. `.aletha/.cache/drive/` stays and
grows by a few small files of the browser tool with every run. Once nobody needs its files, a
person removes it at the top of the repository with `rm -r .aletha/.cache/drive`.

## Helpers

- `browser(ctx)` in `app.mjs` returns `web(label, args, expect)`, which runs
  `aletha drive web <args>` in the run's session and resolves to `{ code, out }`. `label` names the
  step in the transcript, `args` is the list of arguments (`["click", 'role=button[name="Add"]']`),
  `expect` is optional: `{ exit, includes, excludes }`.

The map format and how to add a feature are in `features/README.md`. A driver imports only from
`app.mjs` and from Node's built-in modules.
