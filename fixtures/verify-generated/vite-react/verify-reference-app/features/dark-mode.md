---
covers:
  - "src/App.jsx"
  - "src/styles.css"
last_verified: 2026-11-26
status: verified
---

# Dark mode

## Sub-features

- The checkbox `Dark mode` is unchecked on a first visit, and the page is light: dark text on a
  white background.
- Checking it turns the page dark (light text on a dark background); unchecking it turns the
  page light again.
- The setting is still in effect after the page is loaded again, switched on as well as switched
  off: the checkbox and the colours are as they were before the reload.

## How to get to it (user POV)

Open the app's address. The checkbox labelled `Dark mode` is the last control of the page, below
the todo list. Click it, then load the page again.

## Driving it with aletha verify

`aletha verify drive dark-mode` opens the app and asserts three things at each of five moments:
whether the checkbox `Dark mode` is checked (from a snapshot), and the background colour and the
text colour of the page (`aletha drive web style html background-color` and `… html color`). The
moments are: on a first visit (unchecked, light), after a click on the checkbox (checked, dark),
after `aletha drive web reload` (still checked and dark), after a second click (unchecked, light)
and after a second reload (still unchecked and light). It saves the screenshots
`dark-mode-off.png` and `dark-mode-on.png` and asserts at the end that the page logged no error.

## Gotchas

- The colours are computed values, not the text of `src/styles.css`: the light page is
  `rgb(255, 255, 255)` with text `rgb(26, 26, 26)` (`#ffffff`, `#1a1a1a`), the dark page
  `rgb(26, 26, 26)` with text `rgb(240, 240, 240)` (`#1a1a1a`, `#f0f0f0`). A change to those
  colours in the stylesheet needs the two constants at the top of the driver changed with it.
- Read the colours from `html`: the rules are `:root` and `:root.dark`, and the class `dark` is
  set on the root element. `style body background-color` prints `rgba(0, 0, 0, 0)` light and
  dark alike.
- The dark background and the light page's text are the same colour, `rgb(26, 26, 26)`. Each
  `style` call prints one property, so the driver asserts them in calls of their own.
- The app keeps the setting in the browser's `localStorage` (key `dark-mode`, `on` or `off`, in
  `src/App.jsx`). No driver reads the storage: that the setting is kept shows in the checkbox
  and the colours after `reload`. A second `open` instead of `reload` starts a browser with an
  empty profile, in which the checkbox is unchecked whatever the app stored.
- The second reload follows switching off, after the stored setting had been `on`: an app that
  only ever stored `on` would come back dark there.
- A snapshot prints the state between the name and the ref:
  `- checkbox "Dark mode" [checked] [active] [ref=e12]`. Assert `checkbox "Dark mode" [checked]`,
  and exclude the same string for the unchecked state. After a reload the refs are new ones
  (`f1e12`); the driver uses the role and its name, which stay.
