---
covers:
  - app/reference-app.jsx
  - app/page.jsx
  - app/layout.jsx
last_verified: 2026-12-21
status: verified
---

# Counter

## Sub-features

- The count starts at 0.
- Each click on the counter adds one.
- The count starts over at 0 when the page is loaded again.

## How to get to it (user POV)

Open the app's address. The button "Count: 0" stands below the heading "Aletha reference app" and
shows the count as its own label.

## Driving it with aletha verify

`aletha verify drive counter` asserts `Count: 0`, clicks the button twice and asserts `Count: 1` and
`Count: 2`, then reloads the page and asserts `Count: 0`. It saves the screenshot
`counter-two-clicks` and asserts at the end that the console holds no error.

## Gotchas

- The button's accessible name is the count, so it changes with every click. The driver finds it by
  the pattern `role=button[name=/^Count: /]`, never by one fixed name.
