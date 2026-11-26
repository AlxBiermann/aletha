---
covers:
  - app/reference-app.jsx
  - app/page.jsx
  - app/layout.jsx
last_verified: 2026-11-26
status: verified
---

# Counter

## Sub-features

- The counter button starts at `Count: 0` on a fresh page.
- Each click raises the count by one (`Count: 1`, then `Count: 3` after two more clicks).
- The count lives in the page's memory: after a reload it starts over at `Count: 0`.

## How to get to it (user POV)

Open the app's address. The counter is the button under the heading "Aletha reference app"; its
label is its count.

## Driving it with aletha verify

`aletha verify drive counter` opens the page, asserts `button "Count: 0"`, clicks the button once
and asserts `Count: 1`, clicks twice more and asserts `Count: 3`, reloads and asserts
`Count: 0` again, and ends with `console error` at `Errors: 0`. The target is
`role=button[name=/^Count: /]`, since the name changes with each click.

## Gotchas

- The snapshot prints the button quoted as a whole (`- 'button "Count: 0" [ref=e4]'`), because its
  name holds a colon and a blank; `includes: ['button "Count: 0"']` still matches.
- The page logs one `info` message, `reference app ready`, when its client code loads; it is no
  error and `console error` does not count it.
