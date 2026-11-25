---
covers:
  - "src/App.jsx"
  - "src/styles.css"
last_verified: 2026-11-25
status: draft
---

# Dark mode

## Sub-features

- The checkbox `Dark mode` is unchecked on a first visit, and the page is light.
- Checking it turns the page dark (light text on a dark background); unchecking it turns the
  page light again.
- The setting is stored in the browser's `localStorage` (key `dark-mode`, `on` or `off`) and is
  still in effect after the page is loaded again.

## How to get to it (user POV)

Open the app's address. The checkbox labelled `Dark mode` is the last control of the page, below
the todo list. Click it, then load the page again.

## Driving it with aletha verify

`aletha verify drive dark-mode` opens the app, asserts that the checkbox `Dark mode` is not
checked, saves the screenshot `dark-mode-off.png`, clicks the checkbox, asserts that it is checked,
saves the screenshot `dark-mode-on.png` and asserts that the page logged no error. Then it fails
on purpose and names what it could not drive: the reload, and the colours of the page. A complete
driver would load the page again in the same browser profile and assert that the checkbox is
still checked and the page still dark.

## Gotchas

- This feature is a draft because the driver lacks two things, not because the app is at fault.
  `aletha drive web` has no action that loads the page again: `press F5` leaves the page as it
  is, and a second `open` starts a browser with an empty profile, in which the checkbox is
  unchecked again. And a snapshot holds roles, names and states, no colours: that the page turned
  dark shows only in `dark-mode-on.png`.
- A snapshot prints the state between the name and the ref:
  `- checkbox "Dark mode" [checked] [active] [ref=e12]`. Assert `checkbox "Dark mode" [checked]`,
  and exclude the same string for the unchecked state.
- Looked at by hand, the first part works: `dark-mode-on.png` shows light text on a dark page.
