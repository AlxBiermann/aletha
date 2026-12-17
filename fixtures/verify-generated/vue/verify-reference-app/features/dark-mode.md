---
covers:
  - src/App.vue
  - src/styles.css
last_verified: 2026-12-17
status: verified
---

# Dark mode

## Sub-features

- A fresh browser starts in light mode with an unchecked box, dark text and white background.
- Turning Dark mode on checks the box and switches to light text on a dark background.
- Reloading keeps dark mode on.
- Turning it off restores the unchecked box and light palette.
- Reloading keeps dark mode off.

## How to get to it (user POV)

Use the Dark mode checkbox below the todo list. Reload the page to see the saved choice.

## Driving it with aletha verify

`aletha verify drive dark-mode` checks the box state and both computed root colours at first
load, after each toggle and after reloading each choice. It increments the count before each
reload and checks that only the count starts over.

## Gotchas

The stylesheet paints the root element, not the body. Use the same session and reload:
opening a new browser would lose local storage and could hide a broken off switch.
