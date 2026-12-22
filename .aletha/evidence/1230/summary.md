## Summary

`aletha drive` could only drive pages. It now also drives an HTTP API together with the state it leaves in its database, and a command line or full-screen terminal program. A verify skill uses the new drivers through the same runner, which closes what they opened. Two small reference apps show it, and the generator writes a verify skill for each: seven features, all recorded. The [runs CI does not repeat](https://github.com/AlxBiermann/aletha/issues/1230#issuecomment-7934856847) are in one comment. The PR waits for you because of the lockfiles, the fixtures' manifests, `tools/` and the public page.

## Changes

- `aletha drive http <METHOD> <url>` sends a request to an app on this machine and judges status, headers and JSON values, one line per mismatch. Cookies and saved values last for the session. Tokens and cookies are printed as `***`.
- `aletha drive db query|snapshot|diff` reads SQLite, or PostgreSQL through `psql`, and names the rows a request added, removed or changed. The database engine refuses every write. A PostgreSQL URL comes from an environment variable and is never printed.
- `aletha drive tty start|send|press|wait|screen|resize|exit-code|close` runs a command in a terminal of its own and reads its visible screen.
- `aletha verify drive` closes the sessions of all three at the end, and `aletha verify cleanup` after a killed run. `launch` may resolve to `url: null` for an app without an address.
- New reference apps `http-api` (todos in SQLite) and `cli-tui` (prompt and full-screen list), without dependencies. An API that answers `201` without storing is caught by its database state only.
- `create-verification-skill` has `references/http.md` and `references/tty.md`. The skills a fresh agent wrote with them are under `fixtures/verify-generated/`.
- `docs/architecture/drive.md` describes the shape every driver keeps, for the Android driver of #1237.
- One new dev dependency: `@xterm/headless` 6.0.0 (MIT, no dependency, no install script), which reads the screen. A project that uses `drive tty` installs it too.

## After merge

none

## Risks and deviations

- The terminal comes from the system's `script` command, not from `node-pty` as the ticket first said. `node-pty` 1.1.0 has no Linux binary and would need an install script, which CI does not run; `@lydell/node-pty` has one only as a beta. The cost: no Windows, and Alpine needs `util-linux-misc`.
- `aletha drive tty` starts a helper file, `tty-holder.mjs`, with the running Node. That adds one line to the list of code the bundle may run (`tools/promote-code.mjs`) and one file to the npm package.
- The helper leads a process group of its own and is closed by its session, as Playwright's daemon is. The ticket wanted it in the run's group, but the runner ends that group after each call.
- Beyond the ticket: `--expect-header`, `--save-secret` and `--no-redirect`, and a verify run passes on variables named `ALETHA_DB_…`, so that a skill can reach a PostgreSQL test database.
- CI tests the PostgreSQL path with a stand-in for `psql`. The real server was tried by hand, see the comment.
- `references/tty.md` got two sentences after the last cold run, from the review: a password typed with `send` shows in the transcript, and which close blocks a run prints.
- `aletha drive tty close` ends the process group of a finished command by its number. Should the system have given that number to another program's group in the meantime, that group would be ended instead. This is very unlikely, and the reviewer did not block on it.
- `aletha drive tty close` does not reach a daemon, nor a background job that an interactive shell started before it ended.
- The public page `docs/site/cli.html` now lists the three drivers. It joined the ticket's Scope after the start, and you have uncommitted edits elsewhere in that file.
- This PR changes files that #1198, #1199, #1226 and #1227 change too, by a few lines each.

## Untested until merge

none
