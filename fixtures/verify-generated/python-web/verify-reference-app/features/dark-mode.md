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

- A fresh browser shows the light theme: the checkbox "Dark mode" is unchecked, the page's
  background is `rgb(255, 255, 255)` and its text `rgb(26, 26, 26)`.
- Checking "Dark mode" switches to the dark theme: background `rgb(26, 26, 26)`, text
  `rgb(240, 240, 240)`.
- Dark mode stays on over a reload: the checkbox is still checked and the theme still dark.
- Unchecking it switches back to the light theme, and that stays over a reload too.

## How to get to it (user POV)

Open the app's start page. The checkbox "Dark mode" is at the bottom of the page; checking it
turns the page dark, and the browser remembers the choice the next time the page loads.

## Driving it with aletha verify

The driver opens the start page and asserts the light theme (unchecked box, both colours of
`html`). It checks the box and asserts the dark theme, saves the screenshot `dark-mode`, clicks
the counter to `Count: 1`, reloads, asserts `Count: 0` (the page really loaded again) and the dark
theme. It unchecks the box, asserts the light theme, clicks the counter, reloads, asserts
`Count: 0` and the light theme again. It ends by asserting the console holds no error.

## Gotchas

- The theme is set by `:root` and `:root.dark` in `styles.css`, so the colours are read with
  `style html background-color` and `style html color`; `body` has no background of its own.
- The setting is kept in `localStorage` under `dark-mode` (`on` or `off`). A second `open` starts
  an empty browser profile and would lose it, so persistence is driven with `reload`.
- Every theme assertion checks the checkbox state and both colours.
