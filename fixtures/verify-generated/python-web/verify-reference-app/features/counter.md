---
covers:
  - reference_app/static/index.html
  - reference_app/static/app.js
  - reference_app/web.py
last_verified: 2026-12-21
status: verified
---

# Counter

## Sub-features

- The button reads "Count: 0" when the page opens.
- Each click adds one, and the button's own text shows the new count.
- The count is not stored: after a reload of the page it is 0 again.

## How to get to it (user POV)

Open the app's start page. The button is the first control, right below the heading "Aletha
reference app".

## Driving it with aletha verify

The driver opens the page, asserts `button "Count: 0"`, clicks the button twice and asserts
`Count: 1` and then `Count: 2` with the previous count gone. It reloads the page and asserts
`Count: 0` again, then that the console holds no error.

## Gotchas

- The count is the button's accessible name, so the name changes with each click: the driver
  clicks `role=button[name=/^Count: /]`, never a fixed count.
- The snapshot prints the button's line in single quotes, because the name holds a colon:
  assert `button "Count: 1"`, which is inside them.
