---
covers:
  - server.mjs
last_verified: 2026-12-22
status: verified
---

# Health check

## Sub-features

- `GET /api/health` answers `200` with the JSON body `{"ok":true}`.
- Another method on that path is refused with `405` and a JSON error.

## How to get to it (user POV)

A monitor or a deploy script requests `/api/health` at the address the API printed when it started.
It needs no sign-in and no data.

## Driving it with aletha verify

`drivers/health-check.mjs` sends the `GET` and compares status, content type and the whole body, then
sends a `POST` and expects `405` with the error `POST is not allowed here`.

## Gotchas

- The route answers without a query to the database: a pass says the process serves requests, not
  that the todos can be read. `keep-todos` shows that.
