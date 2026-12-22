---
covers:
  - src/main/resources/static/app.js
  - src/main/resources/static/index.html
  - src/main/resources/static/styles.css
last_verified: 2026-12-22
status: verified
---

# Dark mode

## Sub-features

- A first visit is light and the checkbox "Dark mode" is not checked.
- Checking the box makes the page dark at once: background, text, accent colour and the browser's
  own colour scheme change.
- Clearing the box makes the page light again at once, in all four.
- The setting, on or off, is still there after a reload, checkbox and colours alike.

## How to get to it (user POV)

Open the app at `/`. The checkbox "Dark mode" is the last element of the page, below the todos.

## Driving it with aletha verify

The driver asserts the light page, checks the box, asserts the dark page, reloads and asserts it
again; then the same with the box cleared. Each assertion of a mode covers the checkbox and the four
computed values of `html`: `background-color`, `color`, `accent-color` and `color-scheme`. Before
each reload it clicks the counter, and `Count: 0` afterwards shows that the page loaded again. It
ends with an empty error console. Screenshots: `dark-mode-on` and `dark-mode-off`.

## Gotchas

- The colours are set on the root element, so `style` reads `html`; `body` has no background of its
  own.
- The page ignores the system's colour scheme: a first visit is light on every machine.
- The setting is kept in the browser's `localStorage` under `dark-mode`, not on the server. A second
  `open` starts an empty profile and loses it; only `reload` shows that it is kept.
