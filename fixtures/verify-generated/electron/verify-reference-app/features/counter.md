---
covers:
  - index.html
  - renderer.js
last_verified: 2026-12-21
status: verified
---

# Counter

## Sub-features

- A fresh start shows the button `Count: 0`.
- Every click on the button adds one to the number it shows.
- The count is not kept: when the page loads again it starts over at `Count: 0`.

## How to get to it (user POV)

Start the app. The button is near the top of its one window, below the line with the Electron
version.

## Driving it with aletha verify

The driver attaches to the running app, asserts `Count: 0`, clicks the button three times and
asserts `Count: 1`, `Count: 2` and `Count: 3`, each in a new snapshot that no longer holds the
number before. It saves the screenshot `counter-3`, reloads the page, asserts `Count: 0` and that
the console holds no error.

## Gotchas

- The button's name is its count, so a target that names the count matches only once: the driver
  clicks `role=button[name=/^Count: /]`.
- The snapshot prints the button's line in single quotes as a whole, because its name holds a
  colon. `button "Count: 0"` is still found inside that line.
- The drivers of `dark-mode` and `electron-version` use this counter to show that a reload
  happened. When the count is ever stored, they need another sign.
