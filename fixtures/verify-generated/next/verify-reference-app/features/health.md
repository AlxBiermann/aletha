---
covers:
  - app/api/health/route.js
last_verified: 2026-11-26
status: verified
---

## Sub-features

- `GET /api/health` answers status 200 with content type `application/json` and the body
  `{"ok":true}`.
- A method the route does not handle (`POST`) is answered 405, without a content type and with an
  empty body.

## How to get to it (user POV)

The users of this route handler are programs (a load balancer, a monitor): they request
`/api/health` at the app's address. It has no page.

## Driving it with aletha verify

The driver needs no browser. It requests `<url>/api/health` with Node's `fetch` through `ctx.run`,
once with `GET` and once with `POST`, prints status, content type and body as JSON, and asserts
`200 application/json "{\"ok\":true}"` and `405 null ""`.

## Gotchas

- The route is rendered on the server for every request (`ƒ /api/health` in the build's route
  list), so it answers at once after the ready line.
- The 405 for `POST` comes from Next.js itself, which answers every method the file does not
  export.
