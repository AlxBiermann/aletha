---
covers:
  - src/App.jsx
  - src/main.jsx
last_verified: 2026-11-26
status: verified
---

## Sub-features

- The counter button starts at `Count: 0` on a freshly opened page.
- Each click on the button adds one to the count shown on the button (`Count: 1`, then `Count: 3` after three clicks).

## How to get to it (user POV)

Open the app's page: the button `Count: 0` stands right below the heading "Aletha reference app".
Click it; its label shows the new count.

## Driving it with aletha verify

`aletha verify drive counter` opens the page, asserts `button "Count: 0"` (and no `Count: 1`),
clicks the button once and asserts `button "Count: 1"` with `Count: 0` gone, clicks twice more and
asserts `button "Count: 3"` with `Count: 1` and `Count: 2` gone, takes the screenshot `counter-3`
and asserts that the console logged no error.

## Gotchas

- The button's accessible name changes with every click, so the driver targets it by a regular
  expression on its name, `role=button[name=/^Count: /]`, never by its full name.
- Its snapshot line is quoted as a whole, `- 'button "Count: 0" [ref=e5]'`, because the name holds
  a colon and a blank; `button "Count: 0"` still matches inside it.
- The count lives only in the component's memory: it starts at 0 again after a reload. The app
  promises nothing about that, so it is no sub-feature.
