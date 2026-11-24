---
covers:
  - "app/**"
last_verified: 2026-11-24
status: draft
---

# counter

## Sub-features

- A `Count: 0` button that counts up by one on each click.

## How to get to it (user POV)

Open the app's start page; the button is the only control on it.

## Driving it with trellis verify

`trellis verify drive counter` launches the app, opens it with `trellis drive web`, clicks the button once and expects `Count: 1`.

## Gotchas

- A draft until a passing drive is recorded (a later V-1 ticket); `--root` is the app folder.
