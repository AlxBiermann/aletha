---
covers:
  - src/main/resources/static/app.js
  - src/main/resources/static/index.html
last_verified: 2026-12-22
status: verified
---

# Counter

## Sub-features

- The button reads `Count: 0` when the page opens.
- Each click raises the number on the button by one.
- The count lives in the page only: after a reload the button reads `Count: 0` again.

## How to get to it (user POV)

Open the app at `/`. The button stands right below the heading "Aletha reference app"; its label is
the count.

## Driving it with aletha verify

The driver opens `/`, asserts `Count: 0`, clicks the button twice and asserts `Count: 1` and
`Count: 2`, each time with the previous label gone. It reloads the page, asserts `Count: 0` and
ends with an empty error console. Screenshot: `counter-two`.

## Gotchas

- The button's accessible name is the count and changes with every click, so the handle is the
  pattern `role=button[name=/^Count: /]`, never one fixed name.
- The snapshot prints the button in single quotes as a whole, because its name holds a colon
  followed by a blank; `button "Count: 1"` is still found in that line.
