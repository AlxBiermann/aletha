---
name: verify-<app>
description: <What this skill drives in the app and what it captures as evidence, in one sentence. Use when verifying the app or capturing evidence for a change to it.>
---

# Verify <app>

This skill keeps the contract of `aletha verify lint`; `aletha verify doctor`, `list` and `drive`
run it. It never prints its own verdict: the runner does.

## Launch

<What launch(ctx) in app.mjs starts with ctx.start, and the output line that says the app is ready.>

## Doctor

<What doctor(ctx) in app.mjs checks without changing anything, and the fix it names for each thing that is missing.>

## Drive

Run `aletha verify doctor` first, then `aletha verify drive <feature> [--record]`: the runner calls
`launch`, then the driver `drivers/<feature>.mjs`, then `stop()`, and prints the verdict. With
`--record` a pass is recorded beside the map and the map becomes `status: verified`.
`aletha verify list` prints the features and their status.

<What the drivers do in this app, the tool they drive it with, and what they assert.>

## Evidence

Capture a drive as a proof, then register the files it wrote (each with a fixed `--name`):
`aletha evidence run P1 "<claim>" -- aletha verify drive <feature>`, then `aletha evidence artifacts P1`.

<What a drive of this app leaves as evidence besides its transcript, and where.>

## Cleanup

The runner stops what `launch` started, removes its temp folders and closes the browser session
when a drive ends, however it ends; run `aletha verify cleanup` after a run that was killed.

<What else a run of this app leaves behind and the command that removes it, or that it leaves nothing.>

## Helpers

The map format and how to add a feature are in `features/README.md`.

<What app.mjs and the drivers share, and what each helper is for, or that there is none.>
