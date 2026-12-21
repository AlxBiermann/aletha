---
covers:
  - public/app.js
  - public/styles.css
  - templates/index.html.twig
  - src/Controller/PageController.php
last_verified: 2026-12-21
status: verified
---

# Dark mode

## Sub-features

- The page starts light, with the checkbox "Dark mode" unchecked.
- Checking the box makes the page dark at once; unchecking it makes the page light again.
- Dark mode stays on after a reload.
- Dark mode turned off again stays off after a reload.

Light and dark are each defined by four computed values of the `html` element:

| Property           | Light                | Dark                 |
| ------------------ | -------------------- | -------------------- |
| `color`            | `rgb(26, 26, 26)`    | `rgb(240, 240, 240)` |
| `background-color` | `rgb(255, 255, 255)` | `rgb(26, 26, 26)`    |
| `color-scheme`     | `normal`             | `dark`               |
| `accent-color`     | `rgb(0, 108, 99)`    | `rgb(131, 229, 212)` |

## How to get to it (user POV)

Open the app's start page. The checkbox "Dark mode" is the last element, below the todos.

## Driving it with aletha verify

`aletha verify drive dark-mode` asserts the light page, checks the box, asserts the dark page, reloads
and asserts it again; then it unchecks the box and does the same for the light page. Each of these
five assertions reads the checkbox and all four values. Before each reload it clicks the counter once,
and the count back at 0 shows that the page did load again. It ends with a console without errors.
Screenshots: `dark` and `light`.

## Gotchas

- The colours are set on `:root`, so read them from `html`, not from `body`.
- The setting is the key `dark-mode` in `localStorage`, `on` or `off`. A second `open` starts an empty
  profile and loses it; only `reload` keeps it.
- This is the slowest drive, with about forty calls; `Launch` in `SKILL.md` has the times.
- A changed colour in `public/styles.css` fails the drive on purpose: update the table and the
  constants `LIGHT` and `DARK` in the driver.
- The page follows only the checkbox, not the system's colour preference.
