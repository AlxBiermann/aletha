---
covers:
  - src/App.jsx
  - src/index.jsx
last_verified: 2026-12-17
status: verified
---

# Counter

## Sub-features

- The button starts at zero and advances by one with each click.
- Reloading resets the count to zero.

## How to get to it (user POV)

Open the home page and click Count: 0 below the page heading. Click the same button again.

## Driving it with aletha verify

`aletha verify drive counter` checks the button at zero, one and two, then reloads and checks
that zero replaced two.

## Gotchas

The count is part of the button's name. Target the current count, not the initial label.
