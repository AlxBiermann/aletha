---
covers:
  - "app/**"
last_verified: 2026-11-02
status: verified
---

# counter

## Sub-features

- A `Count: 0` button that counts up by one on each click.

## How to get to it (user POV)

Open the app's start page; the button is the only control on it.

## Driving it with aletha verify

`aletha verify drive counter` launches the app, clicks the button once and expects `Count: 1`.

## Gotchas

- A fixture of the `level` driver: the driver writes the run record `counter.run.json` beside this file at run time, with the hashes of this map, `app.mjs` and `drivers/counter.mjs`.
