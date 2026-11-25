---
covers:
  - "src/App.jsx"
  - "src/main.jsx"
  - "index.html"
last_verified: 2026-11-25
status: verified
---

# Counter

## Sub-features

- The page shows a button named `Count: 0` when it is opened.
- Each click on the button raises the number in its name by one.
- The count lives in the page's memory: a page that is opened again starts at 0.

## How to get to it (user POV)

Open the app's address. Under the heading `Aletha reference app` the first control is the button
`Count: 0`; click it.

## Driving it with aletha verify

`aletha verify drive counter` opens the app, asserts the heading and the button `Count: 0`, clicks
the button twice and asserts after each click that the button is named `Count: 1`, then
`Count: 2`, and that the name it had before the click is gone. It saves the screenshot
`counter.png` and asserts that the page logged no error. Then it opens the app's address again
and asserts that the button is named `Count: 0` and that `Count: 2` is gone.

## Gotchas

- The count is part of the button's accessible name, so the target changes with every click:
  `role=button[name="Count: 0"]`, then `role=button[name="Count: 1"]`.
- The snapshot puts the button's line in quotes because its name holds a colon:
  `- 'button "Count: 0" [ref=e5]'`. Assert `button "Count: 0"`, which is inside the quotes.
- The second `open` closes the session's browser and starts a new one, so the messages of the
  first page are gone from `console`: the driver asks for the errors before it opens again.
