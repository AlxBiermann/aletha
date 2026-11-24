---
name: verify-ok
description: Drive the counter page of the verify-skill fixture app end to end and capture the run as evidence. Use when verifying the counter or capturing evidence for a change to it.
---

# Verify the counter app

The app is one static page with a `Count: 0` button. This skill keeps the contract of
`trellis verify lint`; `trellis verify doctor`, `list` and `drive` run it.

## Launch

`app.mjs` exports `launch(ctx)`: it starts the app's server `serve.mjs` with `ctx.start`, waits
for the line naming its URL and resolves to the URL and the `stop()` of that process.

## Doctor

Run `trellis verify doctor`. It imports `app.mjs` and every driver and calls `doctor(ctx)`, which
only reads: it checks that the page and its server exist and names the fix for anything missing.

## Drive

Run `trellis verify drive counter`. The runner calls `launch`, then the driver
`drivers/counter.mjs`, then `stop()`, and prints the verdict; the driver never prints its own.

## Evidence

Capture a drive as a proof with `trellis evidence run P1 "the counter counts" -- trellis verify drive counter`.

## Cleanup

The runner stops the server, removes its temp folders and closes the browser session when a drive
ends, however it ends; run `trellis verify cleanup` after a run that was killed.

## Helpers

The features and their status: `trellis verify list`. The map format is in `features/README.md`.
