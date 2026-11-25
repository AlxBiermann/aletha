---
covers:
  - "app/reference-app.jsx"
  - "app/page.jsx"
  - "app/layout.jsx"
last_verified: 2026-11-25
status: verified
---

# Counter

## Sub-features

- The button under the heading shows `Count: 0` on a page that was just opened.
- Each click raises the number by one; the button's name changes with it.

## How to get to it (user POV)

Open the app's address. The page "Aletha reference app" shows the button `Count: 0` first, above
the todos.

## Driving it with aletha verify

`aletha verify drive counter` opens the page, asserts the heading and `button "Count: 0"`, clicks
the button twice and asserts after each click the new name (`Count: 1`, then `Count: 2`) and that
the earlier names are gone. It saves the screenshot `counter.png` and asserts that the console
holds no error.

## Gotchas

- The button's accessible name holds the count, so its handle changes with every click:
  `role=button[name="Count: 0"]`, then `role=button[name="Count: 1"]`.
- A snapshot prints the button's line in single quotes because of the colon
  (`'button "Count: 0" …'`); assert `button "Count: 0"` without the outer quote.
- The count is kept in the page, not on the server and not in the browser's storage, so a
  reloaded page counts from 0. No driver asserts that: no action loads a page again, and a second
  `open` starts an empty browser, which would show 0 whatever the app stored.
