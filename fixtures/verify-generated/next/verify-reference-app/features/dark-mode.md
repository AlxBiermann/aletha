---
covers:
  - app/reference-app.jsx
  - app/styles.css
  - app/page.jsx
  - app/layout.jsx
last_verified: 2026-11-26
status: verified
---

# Dark mode

## Sub-features

- Dark mode starts off on a fresh browser: the box is unchecked and the page is light (`html` background `rgb(255, 255, 255)`, text `rgb(26, 26, 26)`).
- Checking "Dark mode" makes the page dark (`html` background `rgb(26, 26, 26)`, text `rgb(240, 240, 240)`).
- Dark mode on survives a reload: the box is checked again and the page dark.
- Unchecking it makes the page light again.
- Dark mode off survives a reload too: the box stays unchecked and the page light.

## How to get to it (user POV)

Open the app's address. The checkbox "Dark mode" is at the bottom of the page.

## Driving it with aletha verify

`aletha verify drive dark-mode` opens the page, asserts the box unchecked and the light colours of
`html` with `style`; clicks the box and asserts it checked and the dark colours; reloads, takes
snapshots until the box is checked again, asserts it and the dark background and saves
`dark-mode.png`; clicks the box and asserts it unchecked and the light background; reloads, clicks
the counter and asserts `Count: 1` so the page's code is known to run, then asserts the box
unchecked and the light background. It ends with `console error` at `Errors: 0`.

## Gotchas

- The setting is kept in `localStorage` under `dark-mode` (`on`/`off`); the server renders the box
  unchecked, and an effect after the load reads the stored value. So right after a reload the
  snapshot can still show the server's unchecked box: the driver polls for the checked one, and
  for the unchecked one it first waits for an answer of the page's code (the counter click).
- The colours are set by `:root.dark` in `app/styles.css`, so they are read on `html`; `body`
  has no background of its own.
- A second `open` would start a browser without the stored setting; the promise about the next
  load is driven with `reload`.
