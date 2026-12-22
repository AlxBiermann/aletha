---
covers:
  - reference_app/static/index.html
  - reference_app/static/app.js
  - reference_app/static/styles.css
  - reference_app/web.py
last_verified: 2026-12-21
status: verified
---

# Dark mode

## Sub-features

- On a first visit the checkbox is off and the page is light.
- Switching it on turns the page dark at once: background, text colour, colour scheme and accent.
- Switching it off turns all four back to light.
- The choice is kept over a reload of the page, on as well as off.

## How to get to it (user POV)

Open the app's start page. The checkbox "Dark mode" is the last control, below the todos.

## Driving it with aletha verify

The driver asserts the light page, switches dark mode on, asserts the dark page, reloads and
asserts it again; then the same for switching it off. Each of these five assertions checks the
checkbox and all four CSS properties that `:root` and `:root.dark` set. Before each reload it
clicks the counter, and the count back at 0 shows that the page loaded again. It saves the
screenshots `dark-mode-on` and `dark-mode-off`.

## Gotchas

- The rules are on the root element: read the styles from `html`.
- The app ignores the system's colour preference; only the checkbox decides.
- The setting is in `localStorage`, so only `reload` shows that it is kept: a second `open` starts
  a browser with an empty profile.
- The colours are written into the driver as computed values (`#1a1a1a` is `rgb(26, 26, 26)`). A
  change of the palette in `styles.css` needs the same change there.
- This is the longest drive, about two minutes of the 300 seconds a run may take: every action is
  a process of its own.
