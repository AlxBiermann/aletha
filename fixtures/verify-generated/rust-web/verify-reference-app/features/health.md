---
covers:
  - crates/reference-web/src/main.rs
  - crates/reference-domain/src/lib.rs
last_verified: 2026-12-21
status: verified
---

# Health check

## Sub-features

- `GET /api/health` answers 200 with the content type `application/json` and the body `{"ok":true}`.
- Another method (`POST`) is refused with 405 and an empty body.

## How to get to it (user POV)

Its users are programs, such as a monitor: they request `/api/health` at the address the app prints
when it starts. No page links to it.

## Driving it with aletha verify

`aletha verify drive health` requests the route with Node's `fetch`, once with `GET` and once with
`POST`, and asserts status, content type and body of each answer. It opens no browser and saves no
file.

## Gotchas

- `ok` comes from `healthy()` in `crates/reference-domain/src/lib.rs`, which always returns true: the
  route says that the server answers, nothing more.
- The driver prints the body as a JSON string, so its quotes are escaped in the transcript. An
  answer without a content type is printed as `null`.
