---
covers:
  - src/App.jsx
  - src/main.jsx
  - src/styles.css
  - index.html
last_verified: 2026-12-21
status: verified
---

# Dark mode

Light is the background `rgb(255, 255, 255)` with the text colour `rgb(26, 26, 26)`; dark is
the background `rgb(26, 26, 26)` with the text colour `rgb(240, 240, 240)`.

## Sub-features

- A first visit is light, with the box "Dark mode" unchecked.
- Checking the box turns the page dark.
- The page is still dark, and the box checked, after a reload.
- Unchecking the box turns the page light.
- The page is still light, and the box unchecked, after a reload.

## How to get to it (user POV)

Open the app. The checkbox "Dark mode" is below the todos; click it to switch.

## Driving it with aletha verify

`aletha verify drive dark-mode` checks the box, reloads, unchecks it and reloads again. In each of
the five states it asserts the checkbox and both colours of `html`. Before each reload the counter
stands at 1 and after it at 0, which shows that the page did load again. It ends light and
unchecked with no error in the console, and saves the screenshots `dark-mode-on` and
`dark-mode-off`, each taken after the reload.

## Gotchas

- `src/styles.css` sets the colours on the root element: read them from `html`, not from `body`.
- React applies the stored setting in an effect after it rendered. The driver clicks the counter
  after each load before it reads the state: React has run the effects of the load by the time it
  handles the click.
- The setting is in `localStorage` under `dark-mode` (`on` or `off`). A second `open` starts an empty
  browser profile and loses it; only `reload` shows that it was kept.
