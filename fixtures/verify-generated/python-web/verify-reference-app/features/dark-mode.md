---
covers:
  - reference_app/static/index.html
  - reference_app/static/app.js
  - reference_app/static/styles.css
  - reference_app/web.py
last_verified: 2026-12-19
status: verified
---

# Dark mode

## Sub-features

- A fresh browser opens the page light: the checkbox "Dark mode" unchecked, background
  `rgb(255, 255, 255)` and text `rgb(26, 26, 26)`.
- Checking "Dark mode" turns the page dark: background `rgb(26, 26, 26)` and text
  `rgb(240, 240, 240)`.
- Dark mode stays on, checked and dark in both colours, when the page is loaded again.
- Unchecking it turns the page light again in both colours, and it stays off when the page is
  loaded again.

## How to get to it (user POV)

Open the app's address. The checkbox "Dark mode" is the last control on the page, below the
todos.

## Driving it with aletha verify

The driver opens `app.url` and asserts the unchecked box and both light colours, read with
`style html background-color` and `style html color` and compared whole. It checks the box and
asserts the checked state and both dark colours; clicks the counter to `Count: 1`, reloads,
and asserts `Count: 0` (the page loaded again), the checked box and both dark colours; takes the
screenshot `dark-mode-after-reload`. Then it unchecks the box, asserts both light colours,
clicks the counter again, reloads, and asserts `Count: 0`, the unchecked box and both light
colours, and no console error.

## Gotchas

- The colours are set on the root element (`:root` and `:root.dark` in `styles.css`), so they are
  read from `html`; `body` has no background of its own.
- The setting is kept in the browser's `localStorage` under `dark-mode` (`on` or `off`), not on
  the server. Only `reload` keeps it; a second `open` starts a browser with an empty profile and
  shows the page light whatever was set.
- The counter is in the driver only to prove that the reload happened: its count lives in memory
  and starts over at 0.
