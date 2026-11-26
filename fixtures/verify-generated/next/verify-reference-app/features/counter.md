---
covers:
  - app/reference-app.jsx
  - app/page.jsx
  - app/layout.jsx
last_verified: 2026-11-26
status: verified
---

## Sub-features

- The page opens with the heading "Aletha reference app" and the counter at `Count: 0`.
- Each click on the counter adds one: `Count: 1`, then `Count: 2`, then `Count: 3`.
- The count is kept only in memory: a reload of the page starts it over at `Count: 0`.

## How to get to it (user POV)

Open the app's address. The counter is the first button under the heading, labelled with its
current count (`Count: 0`).

## Driving it with aletha verify

The driver opens the page, asserts the heading and `Count: 0`, clicks the counter three times and
asserts `Count: 1`, `Count: 2` and `Count: 3` after each click (and that the previous count is
gone), reloads and asserts `Count: 0` again, then asserts that the console logged no error.

## Gotchas

- The button's name holds a colon and a blank, so the snapshot prints its line in single quotes
  (`- 'button "Count: 0" [ref=e5]'`); assert the part `button "Count: 0"`. The name changes with
  every click: target it with the regular expression `role=button[name=/^Count: /]`.
