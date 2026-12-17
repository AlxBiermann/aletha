---
covers:
  - src/app/app.component.ts
  - src/app/app.component.html
  - src/styles.css
last_verified: 2026-12-17
status: verified
---

# Dark mode

## Sub-features

- A fresh page opens in light mode with the box clear.
- Checking Dark mode switches to light text on a dark background.
- Unchecking it restores dark text on a white background.
- Each setting survives a reload.

## How to get to it (user POV)

Open the home page and toggle Dark mode below the list.

## Driving it with aletha verify

`aletha verify drive dark-mode` checks the box state and both root colours on entry, after
each toggle and again after reloading each setting. The counter resets on each reload.

## Gotchas

The rule paints `html`, not `body`. Use reload in the same session: opening a new browser loses
local storage. Increment the counter before reloading to distinguish persistence from a no-op.
