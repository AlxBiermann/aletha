---
covers:
  - "app/api/health/route.js"
last_verified: 2026-11-25
status: verified
---

# Health route

## Sub-features

- `GET /api/health` answers with status 200, content type `application/json` and the body
  `{"ok":true}`.
- The answer is rendered on the server for every request; the route keeps no state, so every
  request gets the same answer.
- The route exports only `GET`: another method is refused with status 405.

## How to get to it (user POV)

The users of this route are programs, such as a monitor that asks whether the app is up: they
request `/api/health` at the app's address. No page of the app links to it.

## Driving it with aletha verify

`aletha verify drive health` needs no browser. It requests `/api/health` at the launched address
with `node` and `fetch`, twice with GET and once with POST, and asserts the line
`200 application/json {"ok":true}` for each GET and the status 405 without that body for the POST.

## Gotchas

- `next build` lists the route as `ƒ /api/health` (rendered on demand), the page `/` as `○`
  (prerendered). The route is served from the build like the page: after a change to
  `app/api/health/route.js` build again, `doctor` refuses the old build.
- The refused POST has status 405, no content type and an empty body.
- Opened in a browser the route shows the raw JSON, and a snapshot prints it with escaped quotes;
  the request with `fetch` is the path a program takes and is what the driver asserts.
