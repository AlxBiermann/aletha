---
covers:
  - reference_app/web.py
  - reference_app/domain/__init__.py
last_verified: 2026-12-19
status: verified
---

# Health

## Sub-features

- `GET /api/health` answers with the JSON body `{"ok":true}` and nothing else.

## How to get to it (user POV)

A monitor or another client requests `/api/health` on the app's address; a person can open the
same URL in a browser and sees `{"ok":true}`.

## Driving it with aletha verify

The driver opens `app.url + "/api/health"` in the browser and asserts that the snapshot is one
line of text whose content is exactly `"{\"ok\":true}"`, the way Chromium shows that JSON body.

## Gotchas

- The snapshot holds neither the status code nor the content type; the repository's own
  `test_web.py` and `smoke.mjs` check `200` and `application/json`.
- A missing route answers `404` with `{"detail":"Not Found"}`, which the browser shows the same
  way as a body; the exact-line comparison is what tells the two apart.
