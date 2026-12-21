---
covers:
  - crates/reference-web/static/index.html
  - crates/reference-web/static/app.js
  - crates/reference-web/src/main.rs
last_verified: 2026-12-21
status: verified
---

# Counter

## Sub-features

- The count starts at 0 when the page loads.
- Each click on the button adds one, and the button itself shows the new count.
- Loading the page again starts the count over at 0.

## How to get to it (user POV)

Open the app. The first control under the title is a button that reads `Count: 0`; click it.

## Driving it with aletha verify

`aletha verify drive counter` opens the page, clicks the button twice and asserts its name after
each click (`Count: 1`, `Count: 2`, the previous name gone). It then reloads the page and asserts
`Count: 0`, and that the console holds no error. It saves the screenshot `counter-two.png`.

## Gotchas

- The count is the button's accessible name, so the handle changes with every click: a click that
  names `Count: 0` finds nothing once the count is 1.
- The page files are compiled into the binary: a change to them shows only after
  `cargo build --locked`.
