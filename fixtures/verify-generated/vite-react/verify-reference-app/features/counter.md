---
covers:
  - src/App.jsx
  - src/main.jsx
last_verified: 2026-11-26
status: verified
---

# Counter

## Sub-features

- On a fresh page the counter button reads `Count: 0`.
- Each click on the button adds one to the count shown on the button (0, 1, 2, 3).

## How to get to it (user POV)

Open the app's address. Right under the heading "Aletha reference app" is a button whose label is
the current count, `Count: 0`; clicking it raises the number.

## Driving it with aletha verify

`drivers/counter.mjs` opens the app, asserts the button reads `Count: 0` and no other count, then
clicks the button three times by its role and a name pattern (`role=button[name=/^Count: /]`,
since the name changes with each click) and after each click asserts the snapshot shows exactly
the next count and not the previous one. It saves the screenshot `counter-3` and asserts the
console has no error.

## Gotchas

- The button's accessible name holds a colon followed by a blank, so the snapshot prints its line
  in single quotes as a whole: `- 'button "Count: 3" [ref=e5]'`. Assert `button "Count: 3"`, which
  is inside the quotes.
- The count lives in React state only: a `reload` sets it back to 0. That is not driven as a
  promise of the app.
- The page logs one `info` message, `reference app ready`, on every load; it is not an error.
