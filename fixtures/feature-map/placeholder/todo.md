---
covers:
  - "src/greet/**"
last_verified: 2026-11-17
status: verified
---

# greet

## Sub-features

- Prints a greeting for the name given as the first argument.
- TODO describe the behavior without a name.

## How to get to it (user POV)

Run `demo greet Ada` in a terminal; it prints `Hello, Ada!`.

## Driving it with the CLI harness

Run `node scripts/drive.mjs greet`; it asserts exit 0 and the greeting in the output.

## Gotchas

- The name is not trimmed: quote names that contain spaces.
