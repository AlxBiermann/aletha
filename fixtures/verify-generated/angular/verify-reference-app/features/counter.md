---
covers:
  - src/app/app.component.ts
  - src/app/app.component.html
last_verified: 2026-12-17
status: verified
---

# Counter

## Sub-features

- The button starts at zero.
- Each click adds one.
- Reloading resets the count.

## How to get to it (user POV)

Open the home page and click Count below the title.

## Driving it with aletha verify

`aletha verify drive counter` checks the button at zero, one and two, then reloads and checks zero.

## Gotchas

The count is part of the button's name. Target the current name, not a saved snapshot ref.
