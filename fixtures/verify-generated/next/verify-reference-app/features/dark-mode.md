---
covers:
  - app/reference-app.jsx
  - app/styles.css
  - app/page.jsx
  - app/layout.jsx
last_verified: 2026-12-21
status: verified
---

# Dark mode

## Sub-features

- Dark mode is off on the first visit: the box is not checked, the page has dark text on white.
- Checking the box turns the page dark at once: light text on a dark background.
- Dark mode is still on after the page is loaded again.
- Clearing the box turns the page light again at once.
- Dark mode is still off after the page is loaded again.

## How to get to it (user POV)

Open the app's address. The checkbox "Dark mode" stands at the bottom of the page.

## Driving it with aletha verify

`aletha verify drive dark-mode` asserts each state by three values: the checkbox, and the computed
`background-color` and `color` of `html` (light `rgb(255, 255, 255)` and `rgb(26, 26, 26)`, dark
`rgb(26, 26, 26)` and `rgb(240, 240, 240)`). It asserts light, checks the box, asserts dark, reloads,
asserts dark, clears the box, asserts light, reloads and asserts light. It saves the screenshots
`dark-mode-on` and `dark-mode-off` and asserts at the end that the console holds no error.

## Gotchas

- The server always renders the box unchecked; the browser reads the setting from `localStorage`
  (key `dark-mode`) after the page has loaded. A snapshot right after a load can show the box
  unchecked although dark mode is on. The driver therefore clicks the counter after every load and
  looks at the box up to five times before it fails.
- The count also shows that a reload happened: it is kept only in memory and is 0 again.
- The colours are set on the root element: ask `html`, not `body`.
- A second `open` starts an empty browser profile and loses the setting; only `reload` keeps it.
