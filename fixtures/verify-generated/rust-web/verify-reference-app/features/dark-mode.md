---
covers:
  - crates/reference-web/static/index.html
  - crates/reference-web/static/app.js
  - crates/reference-web/static/styles.css
  - crates/reference-web/src/main.rs
last_verified: 2026-12-21
status: verified
---

# Dark mode

Light is a white background (`#ffffff`) with dark text (`#1a1a1a`); dark is a dark background
(`#1a1a1a`) with light text (`#f0f0f0`).

## Sub-features

- A first visit is light, with the checkbox `Dark mode` unchecked.
- Checking the box makes the page dark at once; unchecking it makes it light again.
- The choice survives a reload, both on and off.

## How to get to it (user POV)

Open the app. The checkbox `Dark mode` is the last control of the page, under the todos.

## Driving it with aletha verify

`aletha verify drive dark-mode` asserts the light first visit, checks the box, reloads, unchecks it
and reloads again. In every state it asserts the checkbox and both computed colours of the root
element. Before each reload it raises the counter to 1, and afterwards it asserts `Count: 0`, which
shows that the page really loaded again. It ends with a console without errors and saves the
screenshots `dark-mode-on.png` and `dark-mode-off.png`.

## Gotchas

- The colours are set on the root element: read them from `html`, not from `body`.
- The choice is kept in the browser's `localStorage`. A second `open` starts an empty profile and
  always shows light; only `reload` shows what was kept.
- The app does not follow the colour scheme of the operating system.
- `styles.css` also switches the accent colour of the controls; the driver does not check it.
