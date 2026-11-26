---
covers:
  - src/App.jsx
  - src/styles.css
  - src/main.jsx
last_verified: 2026-11-26
status: verified
---

## Sub-features

- On a fresh browser the checkbox "Dark mode" is unchecked and the page is light (background `rgb(255, 255, 255)` on `html`).
- Checking it paints the page dark (background `rgb(26, 26, 26)` on `html`).
- The choice is kept for the next load of the page: after a reload the box is still checked and the page still dark.
- Unchecking it paints the page light again, and it stays light after the next reload.

## How to get to it (user POV)

Open the app's page: the checkbox "Dark mode" is the last control, below the todo list. Click it
to switch the page between dark and light.

## Driving it with aletha verify

`aletha verify drive dark-mode` opens the page and asserts that the checkbox is not `[checked]`
and that `style html background-color` prints exactly `rgb(255, 255, 255)`. It clicks the
checkbox, asserts `checkbox "Dark mode" [checked]` and the background `rgb(26, 26, 26)`, takes the
screenshot `dark-mode-on`, reloads and asserts both again. It clicks the checkbox once more,
asserts it unchecked and the background light, reloads and asserts both again; then it asserts
that the console logged no error.

## Gotchas

- The dark colours come from the rule `:root.dark` in `src/styles.css`, which paints the root
  element: read the colour with `style html background-color`; `body` has no background of its own.
- The setting is kept in the browser's `localStorage` under the key `dark-mode` (`on`/`off`),
  nothing on the server. Only `reload` shows it: a second `open` starts a browser with an empty
  profile, where dark mode is off whatever the first browser stored.
- The driver compares the trimmed output of `style` with the colour exactly instead of using
  `includes`.
