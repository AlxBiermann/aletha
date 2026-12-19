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

- The page opens with the button `Count: 0`.
- Each click on the button adds one to the count it shows (`Count: 1`, then `Count: 2`).

## How to get to it (user POV)

Open the app's address. The counter is the first button under the heading "Aletha reference app".

## Driving it with aletha verify

The driver opens `app.url`, asserts that the snapshot holds `button "Count: 0"` and no
`button "Count: 1"`, clicks the button twice by its role and a name that matches any count
(`role=button[name=/^Count: /]`), asserts `Count: 1` after the first click and `Count: 2` after
the second, and that the console holds no error.

## Gotchas

- The button's name changes with every click, so the driver targets it by a regular expression on
  its name, never by its full name or a ref.
- The snapshot prints the button's line in single quotes (`- 'button "Count: 0" [ref=…]'`), since
  its name holds a colon followed by a blank: assert `button "Count: 0"`, without the quote.
- The count lives only in the page's memory: a reload starts it over at 0 (the dark-mode driver
  uses that to show that a reload happened).
