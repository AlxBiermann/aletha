---
covers:
  - src/main/java/com/example/reference/web/HealthController.java
  - src/main/java/com/example/reference/domain/Health.java
last_verified: 2026-12-22
status: verified
---

# Health route

## Sub-features

- `GET /api/health` answers with status 200, content type `application/json` and exactly the body
  `{"ok":true}`.

## How to get to it (user POV)

The user is a program, such as a monitor or a deployment: it requests `/api/health` on the app's
address. The page does not link to it.

## Driving it with aletha verify

The driver sends one GET from a Node process of its own, without following a redirect, and compares
status, content type and the whole body. It opens no browser and leaves no screenshot.

## Gotchas

- The answer is a constant: it says that the server is up and routes requests, nothing about
  anything behind it.
