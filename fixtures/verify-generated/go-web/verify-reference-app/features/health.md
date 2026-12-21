---
covers:
  - cmd/web/main.go
  - internal/web/web.go
  - internal/domain/domain.go
last_verified: 2026-12-21
status: verified
---

# Health route

## Sub-features

- `GET /api/health` answers with status 200, the content type `application/json` and the body
  `{"ok":true}`.
- A method the route does not offer (`POST`) is refused with status 405 and `Allow: GET, HEAD`.

## How to get to it (user POV)

Its users are programs, such as a monitor: they request `/api/health` below the app's address. The page
neither links to it nor calls it.

## Driving it with aletha verify

`aletha verify drive health` requests the route from the launched server with Node's `fetch`, once with
`GET` and once with `POST`, and asserts one printed line each: status, content type, `Allow` header and
body. It opens no browser.

## Gotchas

- The route answers `ok` as soon as the server runs; `CurrentHealth` in `internal/domain/domain.go`
  checks nothing else. A pass shows that the server answers, not that the page works.
- The refusal of other methods comes from the pattern `GET /api/health` in `internal/web/web.go`; no
  handler of the app writes it.
