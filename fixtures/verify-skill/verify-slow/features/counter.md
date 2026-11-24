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

`trellis verify drive counter` launches the app and would open it with `trellis drive web`; the launch never gets ready, so the driver never runs.

## Gotchas

- The launch waits for a line the server never prints: this skill exists to show the launch timeout.
