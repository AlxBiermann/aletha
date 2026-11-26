---
covers:
  - app/reference-app.jsx
  - app/styles.css
  - app/layout.jsx
last_verified: 2026-11-26
status: verified
---

## Sub-features

- The page opens light: the box "Dark mode" is unchecked, the page's background white
  (`rgb(255, 255, 255)`) and its text dark (`rgb(26, 26, 26)`).
- Checking "Dark mode" turns the page dark: background `rgb(26, 26, 26)`, text
  `rgb(240, 240, 240)`.
- Checked, the setting survives a reload: the box is checked again and the page dark.
- Unchecking it turns the page light again.
- Unchecked, the setting survives a reload: the box stays unchecked and the page light.

## How to get to it (user POV)

Open the app's address. The box "Dark mode" is below the todo list.

## Driving it with aletha verify

The driver opens the page and asserts the box unchecked and both light colours of `html`. It
clicks the counter (kept only in memory) to `Count: 1`, checks "Dark mode" and asserts the box
checked and both dark colours, then takes the screenshot `dark-mode-on.png`. It reloads, asserts
the counter started over at `Count: 0` (so the page did load again), waits with a loop of
snapshots until the box shows checked, and asserts both dark colours. It unchecks the box and
asserts it unchecked and both light colours, clicks the counter to `Count: 1`, reloads, asserts
`Count: 0`, clicks the counter again and asserts `Count: 1` (the page's code has taken over), and
only then asserts the box unchecked and both light colours. Last it asserts that the console
logged no error.

## Gotchas

- The colours are set on the root element (`:root` and `:root.dark` in `app/styles.css`), so the
  driver reads them with `style html background-color` and `style html color`;
  `style body background-color` printed `rgba(0, 0, 0, 0)`.
- The setting is read from `localStorage` in an effect: the server renders the box unchecked, and
  right after a reload a snapshot can still show that default. The driver therefore waits for the
  checked box with a loop of snapshots, and before asserting the unchecked state after a reload
  it first has the page's code answer a click (the counter).
- Each drive starts with an empty browser profile, so the page always opens light.
