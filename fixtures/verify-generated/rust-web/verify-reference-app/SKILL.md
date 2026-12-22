---
name: verify-reference-app
description: Drives the Aletha reference app, a web page served by a Rust (axum) server, in a headless browser and records that its counter, todos, dark mode and health check work. Use when a change touches crates/, the Cargo files or the page's static files, when you need proof that a feature of the app works for a user, or when you add a feature to it.
---

# Verify reference-app

This skill keeps the contract of `aletha verify lint`; `aletha verify doctor`, `list` and `drive`
run it. It never prints its own verdict: the runner does.

## Launch

`launch` runs `cargo run --locked --quiet -p reference-web` at the top of the repository, the start
command of the repository's `smoke.mjs`. It sets no environment variable, and the app reads none.

- Ready line: `reference-web listening on http://127.0.0.1:<port>`. The server binds port 0, so the
  system picks a free port; there is no option for it.
- Time: the start takes about a second when the build is current, which `doctor` makes sure of.
  A first `cargo build --locked` took 15 seconds on an Apple silicon Mac with the crates fetched.
- The page's files are compiled into the binary. `cargo run` rebuilds what changed, but `doctor`
  refuses a stale build before it comes to that.
- Data: the server keeps none and there is nothing to seed. The page keeps its dark mode setting in
  the browser's `localStorage`, and every drive starts with an empty browser profile.
- The page loads from its own origin only. Nobody signs in.
- Two instances can run side by side. Two drives of the same feature cannot: they share one browser
  session, and the second closes the first one's browser.

## Doctor

`aletha verify doctor` only reads. It reports the first of these that is wrong:

| It reports                                                   | Fix                              |
| ------------------------------------------------------------ | -------------------------------- |
| cargo is not on the `PATH`                                   | install Rust with rustup         |
| the toolchain of `rust-toolchain.toml` is not installed      | `rustup toolchain install`       |
| the crates are not fetched, or `Cargo.lock` does not match   | `cargo fetch --locked`           |
| the app is not built (`target/debug/reference-web`)          | `cargo build --locked`           |
| the build is older than a file or folder it is made from     | `cargo build --locked`           |

- When `cargo fetch --locked` itself says that the lock file needs to be updated, a manifest was
  changed without it: run `cargo build` once and commit `Cargo.lock` with the manifest.
- The age of the build is that of `target/debug/reference-web.d`, not of the binary: `cargo build`
  rewrites that file on every run, and the binary only when it compiled something. The inputs are
  `Cargo.toml`, `Cargo.lock`, `rust-toolchain.toml` and everything below `crates/`.
- Once in about forty builds `doctor` still called the build older than `app.js` right after
  `cargo build --locked`; the cause was not found and it did not come back. The next build cleared it.
- A run does not see `CARGO_TARGET_DIR`: build without it, so that the build lands in `target/`.
- `doctor` does not check for the browser. When Playwright or its browser is missing, the first
  `open` of a drive says so and names the command that installs it.

## Drive

Run `aletha verify doctor` first, then `aletha verify drive <feature> [--record]`: the runner calls
`launch`, then the driver `drivers/<feature>.mjs`, then `stop()`, and prints the verdict. With
`--record` a pass is recorded beside the map and the map becomes `status: verified`.
`aletha verify list` prints the features and their status.

The page's features are driven with `aletha drive web` in a headless Chromium, from the start page.
The handles are roles and accessible names as `aletha drive web snapshot` prints them, such as
`role=button[name="Add"]`; the app has no test ids. The drivers assert the page's snapshot and, for
dark mode, computed colours after each action. The health check has no page: its driver requests the
route with Node's `fetch`.

## Evidence

A drive's proof is its transcript on standard output and, with `--record`, the run record
`features/<feature>.run.json`. The repository has no `.aletha/policy.json`, which `aletha evidence`
needs, so there is no ticket evidence to capture here.

The drivers of the page also save screenshots to `.aletha/.cache/drive/<session>/` at the top of the
repository, under fixed names that the next run replaces: `counter-two.png`, `todos-two.png`,
`dark-mode-on.png` and `dark-mode-off.png`. The transcript prints an `artifact: screenshot` line with
the path of each. The browser tool leaves its small files (`cli.config.json`, `page-<time>.yml`,
`console-<time>.log`) beside them. `.gitignore` keeps `.aletha/.cache/` out of git.

What a proof has to show:

- the real user path: the clicks and keys of a user, never a call into the page's script or an
  endpoint made for tests;
- the action and the state it led to, not only the last screen;
- side effects beside what is visible: here, that a setting is still there after a reload;
- no mock. The app talks to no outside system, so there is no boundary for one.

## Cleanup

The runner stops what `launch` started, removes its temp folders and closes the browser session
when a drive ends, however it ends, also on Ctrl-C. After a run that was killed with `kill -9`, run
`aletha verify cleanup`: it stops the process groups, closes the browser session and removes the temp
folders that run left, and nothing else.

A launch creates no state of its own: no data folder and no temp folder. `cargo run` writes only into
`target/`, which git ignores.

Neither the runner nor `aletha verify cleanup` removes evidence. `.aletha/.cache/drive/` stays and
grows by a few small files with every run; once nobody needs its files, remove it with
`rm -r .aletha/.cache/drive`.

## Helpers

The map format and how to add a feature are in `features/README.md`. A driver imports helpers from
`../app.mjs` and from Node's built-in modules only.

- `browser(ctx)` in `app.mjs` returns `web(label, args, expect)`, which runs
  `aletha drive web` with the array `args` in the run's session. `expect` is optional:
  `{ exit, includes, excludes }`. It resolves to `{ code, out }`.
- `texts(ctx, out, role)` in `app.mjs` returns the text of every element of `role` in the snapshot
  `out`, in order, with `""` for one without text. It fails the drive on a line it cannot read:
  extend it then, never skip the line.
- `shows(label, todos, error)` in `drivers/todos.mjs` takes a snapshot and asserts the whole list
  `todos`, in order, and whether the alert is on screen (`error`, a boolean). It resolves to the
  snapshot. `fieldIsEmpty(out)` asserts in such a snapshot that the field `New todo` is empty.
- `looks(when, dark, count)` in `drivers/dark-mode.mjs` asserts the checkbox, both colours and the
  count; `when` starts the labels, `dark` is a boolean. `reload(when, dark)` raises the count from 0
  to 1, reloads the page and asserts that the look stayed and the count is 0 again.
- `request(label, method, answer)` in `drivers/health.mjs` requests `/api/health` and asserts the
  printed line: status, content type and the body as a JSON string.
