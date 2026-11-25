---
covers:
  - "index.html"
  - "renderer.js"
last_verified: 2026-11-25
status: verified
---

# Counter

## Sub-features

- The button under the version line starts as `Count: 0` when the app starts.
- Every click on it adds one: `Count: 1`, then `Count: 2`.

## How to get to it (user POV)

Start the app (`pnpm run start`). Its one window shows the heading "Aletha reference app", a line
with the Electron version and below it the button `Count: 0`. Click the button.

## Driving it with aletha verify

`aletha verify drive counter` attaches to the running app and asserts the button
`Count: 0` in a snapshot. It clicks the button by its role and name, asserts `Count: 1` and that
`Count: 0` is gone, clicks again and asserts `Count: 2`. It ends with `console error` showing
`Errors: 0` and the screenshot `counter.png`.

## Gotchas

- The count is the button's accessible name, so the name changes with every click: the target of
  the second click is `role=button[name="Count: 1"]`, not the one of the first.
- The name holds a colon and a blank, so the snapshot prints the whole line in single quotes
  (`- 'button "Count: 1" [ref=e13]'`). Assert `button "Count: 1"`, without the quote in front.
- The count lives in the page's memory only. Every start of the app begins at 0; nothing is kept.
