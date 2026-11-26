---
covers:
  - renderer.js
  - index.html
  - styles.css
last_verified: 2026-11-26
status: verified
---

# Dark mode

## Sub-features

- Dark mode starts off on a fresh profile: the box is unchecked and the page is light (background
  `rgb(255, 255, 255)`, text `rgb(26, 26, 26)`).
- Checking `Dark mode` makes the page dark (background `rgb(26, 26, 26)`, text `rgb(240, 240, 240)`).
- The setting stays when the page loads again, checked and dark.
- Unchecking it makes the page light again, and that stays when the page loads again.

## How to get to it (user POV)

The checkbox `Dark mode` at the bottom of the app's window. A user checks it and the whole window
turns dark; unchecking it turns it light.

## Driving it with aletha verify

`drivers/dark-mode.mjs` attaches to the app, asserts the unchecked box and reads `background-color`
and `color` of `html` with `style`, comparing each trimmed value exactly. It clicks the box and
asserts `checkbox "Dark mode" [checked]` and the dark colours, saves the screenshot
`dark-mode-on`, reloads the page and asserts the checked box and the dark colours again. Then it
clicks the box off, asserts the unchecked box and the light colours, reloads and asserts both
again, and ends with `console error` and `Errors: 0`.

## Gotchas

- The colours are set by the rules `:root` and `:root.dark` in `styles.css`, so they answer on
  `html`; `body` has no background of its own.
- The setting is kept in the page's `localStorage` under `dark-mode` (`on`/`off`), inside the
  profile folder `launch` makes. Whether it is still there after the app was quit and started
  again is out of reach: a driver cannot start the app a second time, and every launch has a new
  profile. That promise is not driven.
