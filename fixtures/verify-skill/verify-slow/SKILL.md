---
name: verify-slow
description: Drive the counter page of the verify-skill fixture app through a launch that never gets ready. Use when checking that a run fails at its launch timeout and stops what it started.
---

# Verify the counter app, slowly

The app is the same static page as for `verify-ok`. This skill waits for a ready line its server
never prints, so every drive fails in `launch` once its wait of 3 seconds is over.

## Launch

`app.mjs` exports `launch(ctx)`: it starts the app's server `serve.mjs` with `ctx.start` and waits
for a line `ready to serve` followed by a URL; the server prints `listening on` instead.

## Doctor

Run `trellis verify doctor`. It imports `app.mjs` and every driver and calls `doctor(ctx)`, which
only reads: it checks that the page and its server exist and names the fix for anything missing.

## Drive

Run `trellis verify drive counter`. The launch fails with its timeout, so the driver never runs;
with `--timeout 2` the run's own budget ends it first.

## Evidence

Capture the failing drive as a proof with `trellis evidence run P3 "launch times out" --expect-exit 1 -- trellis verify drive counter`.

## Cleanup

The runner stops the server's process group and removes its temp folders when the launch times
out; run `trellis verify cleanup` after a run that was killed.

## Helpers

The features and their status: `trellis verify list`. The map format is in `features/README.md`.
