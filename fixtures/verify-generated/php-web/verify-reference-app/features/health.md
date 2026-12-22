---
covers:
  - src/Controller/HealthController.php
  - src/Domain/Health.php
  - src/Kernel.php
  - public/index.php
  - config/**
last_verified: 2026-12-21
status: verified
---

# Health

## Sub-features

- `GET /api/health` answers 200 with the JSON `{"ok":true}`.
- The route answers no POST: it refuses one with 405 and names GET in the `Allow` header.

## How to get to it (user POV)

Its users are programs, such as a monitor: they request `/api/health` on the app's address. No page
links to it.

## Driving it with aletha verify

`aletha verify drive health` requests the route with Node's `fetch`, once with GET and once with POST,
and asserts the status, the content type, the `Allow` header and, for GET, the exact body. It opens no
browser and takes no screenshot; the transcript is the evidence.

## Gotchas

- The answer is a constant of `src/Domain/Health.php`: it shows that PHP, Symfony and the routing work,
  and checks nothing else.
- The app runs with debug on, so the 405 comes as Symfony's HTML error page and the server logs
  `Uncaught PHP Exception … MethodNotAllowedHttpException` in the stop block of a passing run.
- `covers` holds the front controller, the kernel and the configuration here and not in the maps of
  the page: they serve every route, and this is the cheapest drive that shows they still do.
