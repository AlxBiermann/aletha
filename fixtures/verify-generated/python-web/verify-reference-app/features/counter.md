---
covers:
  - reference_app/static/index.html
  - reference_app/static/app.js
  - reference_app/web.py
last_verified: 2026-12-19
status: verified
---

# Counter

## Sub-features

- The button reads `Count: 0` on a fresh page.
- Each click adds one to the count shown on the button.
- The count lives only in the page: a reload starts it over at `Count: 0`.

## How to get to it (user POV)

Open the app's start page. The button under the heading "Aletha reference app" reads `Count: 0`;
clicking it raises the number by one.

## Driving it with aletha verify

The driver opens the start page, asserts the button `Count: 0`, clicks it three times and asserts
`Count: 1`, `Count: 2`, `Count: 3` after each click (and that the previous value is gone), then
reloads and asserts `Count: 0` again. It ends by asserting the console holds no error.

## Gotchas

- The button's accessible name changes with every click, so the driver targets it with the
  regular expression `role=button[name=/^Count: /]`, never with a fixed name.
- The snapshot quotes the whole line because the name holds `: `
  (`- 'button "Count: 0" [ref=e3]'`); assert `button "Count: 0"`, which sits inside it.
