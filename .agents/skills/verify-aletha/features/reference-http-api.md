---
covers:
  - "fixtures/reference/http-api/**"
last_verified: 2026-12-22
status: verified
---

# reference-http-api

## Sub-features

- `fixtures/reference/http-api/` is the `Aletha reference API`: todos over HTTP in a SQLite file, on
  `node:http` and `node:sqlite` alone. `GET /todos` lists them, `POST /todos` answers `201` with the todo
  and its `location`, `PATCH /todos/:id` changes title or `done`, `DELETE /todos/:id` answers `204`,
  `GET /api/health` answers `{"ok":true}`.
- An empty title is `422` with `{"error":"title must not be empty"}` and stores nothing; an unknown todo or
  route is `404`, another method `405`, a body that is no JSON object `400`.
- `REFERENCE_DB` names the database file, which the app creates with two todos; without it the app exits 1
  naming the variable. `PORT` defaults to a free port. The ready line is
  `Aletha reference API listening on http://127.0.0.1:<port>`.

## How to get to it (user POV)

In `fixtures/reference/http-api`, run `REFERENCE_DB=/tmp/todos.db pnpm start` and call the address it
prints. There is nothing to install or build. `node smoke.mjs` runs the API with a database of its own and
ends with `smoke ok: http-api`.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs reference-http-api`. In a temp copy it runs the
smoke, starts the API and, with `aletha drive http` and `aletha drive db`, asserts: the health route; a
create that shows up in the table; an empty title that is refused and leaves the table as it was; an update
that changes one column; a delete that removes the row. Then a copy whose handler answers `201` without
storing passes the HTTP call and fails the database query with `expected 1 row(s), got 0`.

## Gotchas

- Only the database tells the planted fault: the answer is the same as that of the working app.
- `drive db` prints `done` as `0` or `1`; the API answers `false` or `true`.
