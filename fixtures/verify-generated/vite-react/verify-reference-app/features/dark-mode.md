---
covers:
  - src/App.jsx
  - src/styles.css
  - src/main.jsx
last_verified: 2026-11-26
status: verified
---

# Dark mode

## Sub-features

- On a fresh browser profile the checkbox `Dark mode` is unchecked and the page is light: the root
  element `html` has the background `rgb(255, 255, 255)` and the text colour `rgb(26, 26, 26)`.
- Checking `Dark mode` makes the page dark: `html` gets the background `rgb(26, 26, 26)` and the
  text colour `rgb(240, 240, 240)`.
- The setting is kept in the browser: after a reload the box is still checked and the page still
  dark.
- Unchecking it makes the page light again, and that too survives a reload.

## How to get to it (user POV)

Open the app's address. At the bottom of the page is a checkbox labelled `Dark mode`; checking it
switches the whole page to light text on a dark background.

## Driving it with aletha verify

`drivers/dark-mode.mjs` opens the app, asserts the checkbox is unchecked and reads the computed
`background-color` and `color` of `html` (light). It clicks the checkbox, asserts it is checked and
the colours are the dark ones, saves the screenshot `dark-mode-on`, reloads and asserts both
again. It clicks the checkbox again, asserts unchecked and the light colours, reloads and asserts
them once more. The colours are compared with the whole trimmed output of `style`. Last it
asserts the console has no error.

## Gotchas

- The colours are set by the rule `:root.dark` in `src/styles.css`, on the `html` element; `body`
  answers `rgba(0, 0, 0, 0)` in both states, so the driver reads `html`.
- The setting lives in `localStorage` under the key `dark-mode` (`on`/`off`). Only `reload` keeps
  it; a second `open` starts a fresh profile and is light again, which says nothing about the app.
- `style` prints the computed value (`#1a1a1a` is printed `rgb(26, 26, 26)`).
