---
covers:
  - reference_app/web.py
  - reference_app/domain/**
last_verified: 2026-12-21
status: verified
---

# Health route

## Sub-features

- `/api/health` answers with exactly the JSON `{"ok":true}`.

## How to get to it (user POV)

A monitor, or a person in a browser, opens the app's address with the path `/api/health`. No page
links to it.

## Driving it with aletha verify

The driver opens the route in the browser and asserts the whole text of the answer in the
snapshot, quotes included, so any other answer fails.

## Gotchas

- The status code and the content type are not in the snapshot. The repository's own smoke check,
  `node smoke.mjs`, asserts both (200, `application/json`).
- The route must be declared before the static files are mounted at `/` in `reference_app/web.py`;
  otherwise the mount answers for it.
