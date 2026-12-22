---
covers:
  - app/api/health/route.js
last_verified: 2026-12-21
status: verified
---

# Health route

## Sub-features

- `GET /api/health` answers 200 with the JSON body `{"ok":true}`.
- Another method, such as `POST`, is refused with 405 and an empty body.

## How to get to it (user POV)

Its users are programs, such as a monitor: they request `/api/health` at the app's address. No page
links to it.

## Driving it with aletha verify

`aletha verify drive health-route` sends both requests with Node's `fetch` and asserts the status,
the content type and the whole body of each answer. It opens no browser and saves no file.

## Gotchas

- The 405 comes from Next.js, not from a line in the route's file: it answers so for every method the
  file does not export. It carries no content type, printed as `null`.
- The answer is a constant. It says that the server handles requests, and nothing about the page.
