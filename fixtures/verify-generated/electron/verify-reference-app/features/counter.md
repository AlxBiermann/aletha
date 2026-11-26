---
covers:
  - renderer.js
  - index.html
last_verified: 2026-11-26
status: verified
---

# Counter

## Sub-features

- The counter button starts at `Count: 0`.
- Each click on it adds one to the number on the button.
- The count lives only in the page: it starts over at `Count: 0` when the page loads again.

## How to get to it (user POV)

The button `Count: 0` stands under the version line at the top of the app's only window. A user
clicks it and its label counts up.

## Driving it with aletha verify

`drivers/counter.mjs` attaches to the app, asserts `button "Count: 0"`, clicks the button twice
(target `role=button[name=/^Count: /]`, since its name changes with each click) and asserts
`Count: 1` and then `Count: 2`, each time without the previous label. It saves the screenshot
`counter-2`, reloads the page and asserts `button "Count: 0"` again, then `console error` with
`Errors: 0`.

## Gotchas

- The snapshot prints the button's line in single quotes as a whole (`'button "Count: 0" [ref=e5]'`),
  because its name holds a colon and a blank; `includes: ['button "Count: 0"']` still matches.
- The button's name changes with each click, so a target with a fixed name finds it only once;
  the driver uses the regular expression `/^Count: /`.
