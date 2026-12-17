---
covers:
  - src/App.jsx
  - src/index.jsx
  - src/styles.css
last_verified: 2026-12-17
status: verified
---

# Dark mode

## Sub-features

- A fresh page has Dark mode unchecked, dark text and a white background.
- Checking Dark mode switches to light text on a dark background.
- The checked box and both dark theme colours survive a reload.
- Unchecking restores the light theme, including both colours.
- The unchecked box and both light theme colours survive a reload.

## How to get to it (user POV)

Use the Dark mode checkbox below Todos. Reload, switch it off and reload again.

## Driving it with aletha verify

`aletha verify drive dark-mode` checks the box state and both computed root colours on first
load, after each toggle and after each reload. Before reloading it advances the counter to one
and checks the count returns to zero on the new page.

## Gotchas

The stylesheet paints `html`, not `body`. Reload in the same session: opening a new one loses
the preference stored in the browser under `dark-mode`.
