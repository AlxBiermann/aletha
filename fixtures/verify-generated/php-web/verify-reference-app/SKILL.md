---
name: verify-reference-app
description: Drives the Aletha reference app (a Symfony web page with a click counter, a todo list and a dark mode, plus a JSON health route) in a real browser and over HTTP, and captures transcripts, screenshots and run records as evidence. Use when verifying that this app still works after a change to its page, scripts, styles, controllers or configuration, or when capturing evidence for such a change.
---

# Verify reference-app

This skill keeps the contract of `aletha verify lint`; `aletha verify doctor`, `list` and `drive`
run it. It never prints its own verdict: the runner does.

## Launch

`launch` starts PHP's built-in server with `php -S 127.0.0.1:0 -t public` from the root of the
repository, the command `smoke.mjs` uses. PHP takes a free port and prints it in the ready line, on
standard error: `PHP 8.5.8 Development Server (http://127.0.0.1:PORT) started`, with the real port.

- **Build.** There is none: PHP, templates, script and stylesheet are served from the checkout, so
  a change is live at the next launch.
- **Time.** The ready line comes at once. The first request without `var/cache/dev/` compiles
  Symfony's container and takes a moment longer; it answers when it is done, so nothing has to wait
  for it.
- **Environment.** The app reads no variable it needs and has no secret, no sign-in, no database
  and no seed data. `public/index.php` fixes the environment to `dev` with debug on.
- **Data.** The server keeps none. The todo list and the counter live in the page's memory, the
  dark mode in the browser's `localStorage`; each run gets a browser with an empty profile.
- **What it writes.** Symfony writes its cache to `var/cache/dev/` and the generated files
  `config/reference.php` and `config/schema.json` into the checkout; git ignores all three.
  `APP_CACHE_DIR` in the server's environment does not move the cache: PHP's built-in server does
  not put it into `$_SERVER`, where Symfony looks for it.
- **Side by side.** Two instances may run at once, also from one checkout: drives of all four
  features passed at the same time, starting without a cache. Two drives of the *same* feature from
  one checkout must not: they share a browser session, and the second closes the first one's page.
- **Origins.** The page loads everything from its own origin.

A drive takes from a few seconds (`health`) to about a minute (`dark-mode`, the one with the
most calls), and longer on a busy machine: 135 seconds were measured for `dark-mode` at a load
average above 30. A run is killed after 300 seconds; add `--timeout 600` where that is too short.

## Doctor

Run `aletha verify doctor`. It only reads, and stops at the first thing that is missing:

| It reports                                   | Fix                                             |
| -------------------------------------------- | ----------------------------------------------- |
| `php is not on the PATH`                     | install the PHP version in `.php-version`       |
| `php is …, the app needs …`                  | put a PHP of at least that version on the `PATH` |
| `dependencies are not installed`             | `composer install --no-scripts`                 |
| `vendor/ does not match composer.lock (…)`   | `composer install --no-scripts`                 |

The last one compares the version of every package in `composer.lock`, development packages
included, with `vendor/composer/installed.json`, and checks that the package's folder is there.

`doctor` does not check for the browser: the first `open` of a drive reports a missing Playwright or
browser with the command that installs it. `health` needs no browser.

## Drive

Run `aletha verify doctor` first, then `aletha verify drive <feature> [--record]`: the runner calls
`launch`, then the driver `drivers/<feature>.mjs`, then `stop()`, and prints the verdict. With
`--record` a pass is recorded beside the map and the map becomes `status: verified`.
`aletha verify list` prints the features and their status.

The drivers of the page use `aletha drive web` in a headless Chromium. Their handles are roles with
accessible names, which come from `templates/index.html.twig`: `role=textbox[name="New todo"]`,
`role=button[name="Add"]`, `role=checkbox[name="Dark mode"]` and `role=button[name=/^Count: /]`,
a pattern because the counter's name changes with each click. They assert on snapshots, on computed
styles of the `html` element, and at the end that the console holds no error. `health` requests its
route with Node's `fetch` and asserts the status, the content type and the body.

## Evidence

- **Transcript.** Every call with its command, output and exit code, on the standard output of
  `aletha verify drive`. Nothing saves it; redirect it to a file to keep it.
- **Run record.** `features/<feature>.run.json` after a pass with `--record`. Commit it.
- **Screenshots.** In `.aletha/.cache/drive/<session>/` at the top of the repository, one folder per
  feature, replaced by the next run: `todo-refused.png` and `todo-list.png` (`todos`),
  `counter.png` (`counter`), `dark.png` and `light.png` (`dark-mode`). `health` takes none. The runner
  prints an `artifact:` line for each before its verdict. The entry `.aletha/.cache/` in
  `.gitignore` keeps the folder out of git.

This repository has no `.aletha/policy.json`, so a drive's proof is its transcript and its run
record; `aletha evidence run` does not work here.

A proof shows the real user path, not an internal setter or a test-only endpoint; the action and
the state it led to, not only the last screen; and the side effects beside what is visible, which
here is only what the browser stores. Nothing is mocked: the app talks to no outside system.

## Cleanup

The runner stops what `launch` started, removes its temp folders and closes the browser session
when a drive ends, however it ends, also on Ctrl-C or a `kill`. After a run that was killed with
`kill -9`, run `aletha verify cleanup`: it stops the process groups, closes the browser session and
removes the temp folders that run left, and nothing else. `aletha verify cleanup --dry-run` lists
them first.

These stay, and neither the runner nor `aletha verify cleanup` removes them:

- `.aletha/.cache/drive/`, the evidence. It grows with every run, because the browser tool adds
  `page-*.yml` and `console-*.log` files. Once nobody needs its files: `rm -r .aletha/.cache/drive`.
- `var/cache/dev/`, Symfony's cache. It follows changes to the sources by itself; `rm -r var/cache`
  is safe while no drive runs, and the next launch writes it again.
- `config/reference.php` and `config/schema.json`, which Symfony generates again when they are gone.

## Helpers

The map format and how to add a feature are in `features/README.md`.

- `browser(ctx)` in `app.mjs` returns `web(label, args, expect)`. `web` runs
  `aletha drive web` with the array `args` in the run's session and resolves to `{ code, out }`;
  `expect` is `{ exit, includes, excludes }` and may be left out. It puts `--session` last, so a
  call that needs a `--` in `args` goes to `ctx.aletha` directly.
- `texts(ctx, out, role)` in `drivers/todos.mjs` returns the text of each element with that role in
  the snapshot `out`, in order, `""` for one without text. It fails the drive on a line it cannot
  read; extend its pattern then, never skip the line.
- `shows(label, expected)` in `drivers/todos.mjs` takes a snapshot and compares, for each role in
  `expected`, the whole list of texts: `{ listitem: ["Buy milk"], alert: [] }`.
- `looks(label, theme, count)` in `drivers/dark-mode.mjs` asserts the checkbox, the count and all
  four values of `theme`, which is `LIGHT` or `DARK`.
- `reload()` in `drivers/dark-mode.mjs` counts once and loads the page again; the `looks` after it
  expects the count 0, which shows that the page did load again.
- `request(label, method, expected)` in `drivers/health.mjs` requests the route and expects
  `expected` in the line `status=… type=… allow=… body=…;`, the body cut after 80 characters.
