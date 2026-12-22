---
covers:
  - "packages/cli/src/verify/db*"
  - "packages/cli/src/verify/drive-options.ts"
  - "packages/cli/src/verify/drive-state.ts"
  - "packages/core/src/row-diff*"
  - "packages/core/src/drive-state.ts"
  - "fixtures/drive/db/**"
last_verified: 2026-12-22
status: verified
---

# drive-db

## Sub-features

- `aletha drive db query "<select>" --sqlite <file>` prints each row as one line of JSON and then
  `rows: <n>`; from the 101st row on it only counts them. `--param <json>` fills `?1`, `?2` in order. A
  number JavaScript would round is printed as text and compared by its digits, a blob as `x'<hex>'`.
- `--expect <json>` compares the rows, in order and with every column, and `--expect-rows <n>` their
  number: exit 1 and a line such as `drive db: row 1, column done: expected 1, got 0` per difference.
- `drive db snapshot <name> --table <t>… --sqlite <file>` keeps the rows of tables (at most 10000 each)
  in the session's output folder as `db-<name>.json`, mode 0600. `drive db diff <name>` reads the tables
  again and prints per table `table todos: 1 added, 0 removed, 1 changed` and a line per row (`+`, `-`,
  `~ id=2: done 1 -> 0`), keyed by the primary key. A table without one is refused, and
  so is one whose rows repeat a key (SQLite allows several NULLs in it).
- Read only by the engine, not by reading the SQL. SQLite is opened read-only with `query_only`, and its
  authorizer denies all but reading rows, so `VACUUM INTO` and `ATTACH` fail too. PostgreSQL runs the
  text inside a `READ ONLY` transaction, as a value the server executes: a write and a `COMMIT` in it are
  the server's errors.
- PostgreSQL: `--postgres-env <NAME>` names the variable that holds the URL; the URL is never an
  argument, never printed and never in the snapshot. It is taken apart into the environment of the `psql`
  on the `PATH`, without the caller's own `PG…` settings, password file and `psqlrc`. The host must be this
  machine unless `--allow-host` names it. `$1`, `$2` take the `--param` values.
- One line and exit 1 for a missing database file (which is not created), a file that is no database, a
  server that does not answer, a missing `psql` (with its install), and a variable that is not set.

## How to get to it (user POV)

After a request, `aletha drive db query "SELECT * FROM todos" --sqlite app.db`; around one,
`aletha drive db snapshot before --table todos --sqlite app.db` and `aletha drive db diff before`. With
PostgreSQL, set `ALETHA_DB_URL` and pass `--postgres-env ALETHA_DB_URL`: `aletha verify` passes on
variables named `ALETHA_DB_…` only. Use seed data, never a production database.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs drive-db`. It makes a SQLite file with
`fixtures/drive/db/app.mjs` and asserts: rows printed and equal to the expected ones; a wrong value named
by row and column; `DELETE` and `VACUUM INTO` refused with the file unchanged and no new file; a missing
database refused; a diff without changes, then one that names the row added, removed and changed. The
PostgreSQL path runs in `packages/cli/src/verify/db.test.ts` with a stub `psql`.

## Gotchas

- Measured on 2026-12-22 with Node 24.14: a database opened with `readOnly` alone let `VACUUM INTO` write
  a new file, and `query_only` still left an empty one; hence the authorizer.
- Measured the same day with `postgres:17` and psql on macOS: rows, parameters, snapshot and diff of a
  table with a two-column key, `nextval()` refused, and seven attempts to leave the transaction from
  inside the query, none of which changed a row.
- `node:sqlite` prints an `ExperimentalWarning` when it is loaded; the CLI loads it on first use and
  without the warning, so no other command prints it.
- SQLite has no boolean: `true` as `--param` is `1`, and a row shows `1`.
- `packages/core/src/drive-state.ts` holds the session state of every driver, `drive mobile` included: a
  change for one drifts this map too.
