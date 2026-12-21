---
covers:
  - src/App.jsx
  - src/main.jsx
  - index.html
last_verified: 2026-12-21
status: verified
---

# Counter

## Sub-features

- The counter starts at 0 on a fresh page.
- Each click on it raises the number by exactly one.

## How to get to it (user POV)

Open the app. The button under the heading "Aletha reference app" reads "Count: 0"; click it.

## Driving it with aletha verify

`aletha verify drive counter` opens the page, asserts `button "Count: 0"`, clicks the button three
times and asserts after each click the new number and that the previous one is gone. It ends at
`button "Count: 3"` with no error in the console and saves the screenshot `counter`.

## Gotchas

- The number is part of the button's accessible name, so the name changes with each click: the
  driver targets it with the regular expression `role=button[name=/^Count: /]`.
- The number lives in the page's memory only; a reload starts it over. The `dark-mode` driver uses
  that to show that its reloads happened.
