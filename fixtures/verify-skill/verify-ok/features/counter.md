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

- A draft: `trellis verify drive counter --record` would record a pass and set `verified`, but the committed fixture stays a draft (proofs record in a copy); `--root` is the app folder.
