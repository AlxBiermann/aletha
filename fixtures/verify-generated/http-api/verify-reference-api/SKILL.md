---
name: verify-reference-api
description: Launches the Aletha reference API (todos over HTTP, kept in a SQLite file), drives its features with real requests and checks what they stored in the database. Use when a change touches server.mjs, store.mjs or the start script, or when a behaviour of the API must be proved.
---

# Verify reference-api

This skill keeps the contract of `aletha verify lint`; `aletha verify doctor`, `list` and `drive`
run it. It never prints its own verdict: the runner does. Run every command at the top of the
repository.

## Launch

`launch` runs the package script `start` (`pnpm run start`, which is `node server.mjs`) with two
variables, the only ones the API reads:

- `REFERENCE_DB`: the SQLite file, `todos.db` in an empty temp folder of the run. The API creates the
  file, its table and two seeded todos itself; there is no migration or seed command.
- `PORT=0`: a free port on `127.0.0.1`.

The API is ready when it prints `Aletha reference API listening on http://127.0.0.1:<port>`; the
address is taken from that line. By then the database is open and seeded. There is nothing to install
or to build, so a first start takes no longer than any other: a second or two of the 10 to 25 seconds a
drive takes, far below the runner's limit of 300. pnpm gets `--config.verify-deps-before-run=false`,
so that it does not install first and write a `node_modules` into the checkout.

Instances run side by side, each with its own port and file. Only two drives of the same feature from
one checkout must not run at once: they share a driver session.

## Doctor

`aletha verify doctor` checks the skill folder with the lint and then what the API needs. It reports:

- `package.json`, `server.mjs` or `store.mjs` is missing: `git restore <file>`.
- `node` or `pnpm` is not on the `PATH`: install the versions `package.json` names in `engines` and
  `packageManager`.
- Node.js is older than `engines` in `package.json` asks for (24, for `node:sqlite`): put a newer one
  first on the `PATH`.

## Drive

Run `aletha verify doctor` first, then `aletha verify drive <feature> [--record]`: the runner calls
`launch`, then the driver `drivers/<feature>.mjs`, then `stop()`, and prints the verdict. With
`--record` a pass is recorded beside the map and the map becomes `status: verified`.
`aletha verify list` prints the features and their status.

The drivers send requests with `aletha drive http` to the routes in `server.mjs` and judge status,
headers and body. After each write they read the `todos` table of the run's own SQLite file with
`aletha drive db`. The API has no sign-in.

To explore by hand, start the API in a terminal of your own with a database outside the checkout,
`REFERENCE_DB=/tmp/explore.db pnpm --config.verify-deps-before-run=false run start`, and send
`aletha drive http GET <url>/todos` with the address it printed. Stop it with Ctrl-C.

## Evidence

A drive leaves two things, and no screenshot or video:

- Its transcript, printed to the terminal: every request with its answer, every change of the table,
  and the verdict in the last line. No file of it is kept; redirect the output to keep one.
- With `--record` after a pass, the run record `features/<feature>.run.json`, which is committed.

These two are the proof of a behaviour: this repository has no `.aletha/policy.json`, so
`aletha evidence run` does not work here. The table snapshots a driver compared with stay as
`.aletha/.cache/drive/<session>/db-<name>.json` at the top of the repository, ignored by git; the next
drive of the feature overwrites them. `health-check` takes no snapshot and leaves none.

A proof meets this standard: it sends the requests a client sends, never a call of `store.mjs` or a
route made for tests; it shows the request and the state after it; it shows the stored row beside the
answer, because an answer of `201` says what the handler returned and not what it stored; it mocks
nothing, since the API talks to no outside system.

## Cleanup

The runner stops the API, removes the temp folder with the database and closes the HTTP session when a
drive ends, however it ends. The stop block of a good run holds `[ELIFECYCLE] Command failed.`, a
warning about a missing `node_modules` and `killed by SIGTERM`: that is pnpm being stopped, not a
fault of the API. After a run that was itself killed, `aletha verify cleanup` stops the
process groups, closes the sessions and removes the temp folders it left, and nothing else.

Neither removes evidence. The table snapshots stay until a person removes them with
`rm -r .aletha/.cache/drive`; the run records belong to the repository and stay.

## Helpers

All are exports of `app.mjs`; there are no others.

- `startServer(ctx, db)` starts the API on the SQLite file `db` (an absolute path) and resolves to
  `{ url, stop }`. `launch` uses it, and a driver that starts the API again on the same file.
- `client(ctx)` returns `{ http, db }`, two functions `(label, args, expect)` that run
  `aletha drive http` and `aletha drive db` with `args` in the run's session. `expect` is optional and
  takes `exit`, `includes` and `excludes`.

A driver gets what `launch` resolved to as `app`: `{ url, stop, db }`, `db` being the path of the
SQLite file. The map format and how to add a feature are in `features/README.md`.
