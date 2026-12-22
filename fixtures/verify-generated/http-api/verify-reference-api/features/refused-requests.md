---
covers:
  - server.mjs
  - store.mjs
last_verified: 2026-12-22
status: verified
---

# Refused requests

## Sub-features

- A body that is broken JSON, or JSON but not an object, is refused with `400`.
- A body of more than 100000 bytes is refused with `413`.
- Changing or removing a todo that is not there is refused with `404` and names the id.
- An unknown path is refused with `404`, a method the path does not have with `405`.
- Every refusal is a JSON object with an `error` text and leaves the stored todos as they were.

## How to get to it (user POV)

A client sends a request the API cannot serve, for example a `PATCH` for a todo another client has
removed. It reads the status and the member `error` of the answer to know what to correct.

## Driving it with aletha verify

`drivers/refused-requests.mjs` sends one request per case and compares the status and the whole body.
After each it compares the `todos` table with the snapshot from the start and expects no change.

## Gotchas

- Broken JSON is sent only with an explicit `Content-Type` header; without it `aletha drive http`
  refuses the call itself and the API never sees it.
- The too large body is a file in a temp folder of the run, so the transcript does not print it.
- Refused values of a todo (a blank title, a `done` that is no boolean) belong to `keep-todos`.
- The `500` answer is not driven: no request is known that causes it.
