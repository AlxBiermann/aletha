---
covers:
  - app/api/health/route.js
last_verified: 2026-11-26
status: verified
---

# Health route

## Sub-features

- `GET /api/health` answers `200` with the content type `application/json` and the body `{"ok":true}`.
- A method the handler does not export (`POST`) is answered `405` with no content type and an empty body.

## How to get to it (user POV)

Its users are programs, such as a monitor or a load balancer: they request `/api/health` on the
app's address. No page links to it.

## Driving it with aletha verify

`aletha verify drive health` opens no browser. It requests the route with `node` and `fetch`
through `ctx.run`, once with `GET` and once with `POST`, and asserts the printed status, content
type and body (the body printed as a JSON string).

## Gotchas

- The 405 for `POST` comes from Next.js itself, not from the route's code.
