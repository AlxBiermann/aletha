---
covers:
  - internal/web/static/index.html
  - internal/web/static/app.js
  - internal/web/web.go
last_verified: 2026-12-21
status: verified
---

# Counter

## Sub-features

- The page opens with the button `Count: 0`.
- Each click on the button raises its count by one: `Count: 1`, `Count: 2`, `Count: 3`.
- The count lives in the page's memory only: after a reload the button reads `Count: 0` again.

## How to get to it (user POV)

Open the app's address. The counter is the button directly below the heading `Aletha reference app`.

## Driving it with aletha verify

`aletha verify drive counter` opens the page, asserts `button "Count: 0"`, clicks the button three
times and asserts after each click that the new count is shown and the previous one is gone. It then
reloads the page and asserts `Count: 0` again and no `Count: 3`, and at last that the console holds no
error. It saves the screenshot `counter`.

## Gotchas

- The button's accessible name is its count, so a target with a fixed name stops matching after the
  first click. The driver targets `role=button[name=/^Count: /]`.
- The name holds a colon, so the snapshot prints the whole line in single quotes:
  `- 'button "Count: 1" [ref=e5]'`. Assert `button "Count: 1"`, which leaves both the quote and the
  ref out.
