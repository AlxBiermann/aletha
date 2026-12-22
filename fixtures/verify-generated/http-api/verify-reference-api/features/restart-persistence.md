---
covers:
  - server.mjs
  - store.mjs
last_verified: 2026-12-22
status: verified
---

# Todos survive a restart

## Sub-features

- After a restart on the same database file the list holds every change made before it.
- The restart does not add the seeded todos again, also when one of them was removed.
- A todo added after the restart gets the next free id and is stored in the same file.

## How to get to it (user POV)

An operator stops the API and starts it again with the same `REFERENCE_DB`. Clients find their todos
as they left them, at the new address when `PORT` is not set.

## Driving it with aletha verify

`drivers/restart-persistence.mjs` changes one seeded todo, removes the other and adds one, keeps a
snapshot of the table and stops the API. A request to the old address then fails, which shows that the
process is gone. It starts the API again on the same file with `startServer`, expects the table without
a change and the list as it was, then adds a todo and finds it stored with id `4`.

## Gotchas

- The second start listens on another port: use the address `startServer` returned, not `app.url`.
- The stop is the runner's, a signal to the API; a crash in the middle of a write is not driven.
