---
covers:
  - reference_app/web.py
  - reference_app/domain/**
last_verified: 2026-12-19
status: verified
---

# Health check

## Sub-features

- `GET /api/health` answers the JSON `{"ok":true}` and nothing else.

## How to get to it (user POV)

A monitor or a client calls the app's address plus `/api/health`; the page itself never calls it.

## Driving it with aletha verify

The driver opens `app.url` plus `/api/health` in the browser, takes a snapshot, removes the refs
and states from its lines and asserts that the page shows exactly one line,
`- generic: "{\"ok\":true}"`, so that any other answer fails.

## Gotchas

- The browser shows a JSON body as one line of quoted text with its quotes escaped. A missing
  route answers `{"detail":"Not Found"}`, which the browser shows the same way: the whole line is
  compared, never a part of it.
- The status code and the content type are not in the snapshot, so the driver cannot assert
  them; `test_web.py` and `smoke.mjs` check them outside this skill.
- The route is declared in `reference_app/web.py` before the static mount at `/`; a route added
  after the mount would be answered by the static files instead.
