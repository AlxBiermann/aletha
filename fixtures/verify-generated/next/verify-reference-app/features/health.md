---
covers:
  - "app/api/health/route.js"
last_verified: 2026-11-25
status: verified
---

# Health route

## Sub-features

- `GET /api/health` answers with status 200, content type `application/json` and the body
  `{"ok":true}`, and a second request gets the same answer.
- The route exports only `GET`: a POST is refused with status 405 and an empty body.

## How to get to it (user POV)

The users of this route are programs, such as a monitor that asks whether the app is up: they
request `/api/health` at the app's address. No page of the app links to it.

## Driving it with aletha verify

`aletha verify drive health` needs no browser. It requests `/api/health` at the launched address
with `node` and `fetch`, printing the status, the content type and the body in brackets. It
asserts the line `200 application/json [{"ok":true}]` for two GET requests and the line
`405 null []` for a POST.

## Gotchas

- `next build` lists the route as `ƒ /api/health` (rendered on the server for every request) and
  the page `/` as `○` (prerendered). The answer is the same every time, so a driver cannot tell
  the two apart; it is in the build's output, not in the map's promises.
- The route is served from the build like the page: after a change to
  `app/api/health/route.js` build again, `doctor` refuses the old build.
- The refused POST carries no content type: `fetch` reports it as `null`.
- Opened in a browser the route shows the raw JSON, and a snapshot prints it with escaped quotes;
  the request with `fetch` is the path a program takes and is what the driver asserts.
