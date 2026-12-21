---
covers:
  - index.html
  - renderer.js
  - styles.css
last_verified: 2026-12-21
status: verified
---

# Dark mode

## Sub-features

- A fresh start has the box `Dark mode` unchecked, with dark text on a light background.
- Checking the box gives light text on a dark background.
- Dark mode stays on when the page loads again.
- Unchecking the box brings the light colours back.
- Dark mode stays off when the page loads again after it was switched off.

## How to get to it (user POV)

Start the app. The box `Dark mode` is at the bottom of its one window, below the todos.

## Driving it with aletha verify

The driver attaches to the running app and goes from light to dark and back with a click on the
box, with a reload in each state. It asserts every state by three things: the box, the background
colour and the text colour. Before each reload it counts one on the counter, and after it the
counter shows `Count: 0` again: that shows that the page was loaded anew. It saves the
screenshot `dark-mode-on` and asserts that the console holds no error.

## Gotchas

- The colours are set on the root element (`:root` and `:root.dark` in `styles.css`), so the driver
  reads them from `html`. `style body background-color` printed `rgba(0, 0, 0, 0)`.
- `style` prints computed colours: `#1a1a1a` of the stylesheet is `rgb(26, 26, 26)`. When the
  stylesheet's colours change, `LIGHT` and `DARK` in the driver change with them.
- The setting lives in the page's `localStorage`, in the profile folder of the run. That it is
  still there after the app was quit and started again is not driven and not promised here: a
  driver cannot start the app a second time.
