---
covers:
  - "app/reference-app.jsx"
  - "app/styles.css"
  - "app/page.jsx"
  - "app/layout.jsx"
last_verified: 2026-11-25
status: draft
---

# Dark mode

## Sub-features

- The checkbox "Dark mode" at the bottom of the page is unchecked in a browser that never used
  the app, and each click checks or unchecks it.
- While it is checked the page is dark (light text on a dark background), otherwise light.
- The setting is stored in the browser (`localStorage`, key `dark-mode`, `on` or `off`) and is
  applied again when the page is loaded the next time.

## How to get to it (user POV)

Open the app's address. The checkbox "Dark mode" is the last control on the page, below the todos.

## Driving it with aletha verify

`aletha verify drive dark-mode` opens the page, asserts the unchecked box, checks it and asserts
`checkbox "Dark mode" [checked]`, saves the screenshot `dark-mode-on.png`, unchecks it and asserts
the unchecked box, checks it again and asserts a console without errors. That is the first
bullet. Then it fails with `ctx.fail`, naming what it cannot do: assert the colours, and load the
page again to see the stored setting applied.

## Gotchas

- This feature has no recorded pass, and the fault is not in the app. `aletha drive web` has no
  action that loads a page again (`press F5`, `press Meta+r`, `press Control+r` and
  `press ControlOrMeta+r` ended with `ok` and left the page as it was), and a second `open`
  starts a browser with an empty profile, which holds no stored setting. A snapshot holds no
  styles, so the dark page is only in the screenshot, for a person to look at. The feature
  passes on the day a driver can reload a page and read a colour; until then it stays a draft
  and is not cut down to the checkbox.
- The server renders the box unchecked for everyone; the stored setting is applied by the
  browser's code after the page has loaded. A driver that can reload must take snapshots in a
  loop until the box is checked instead of asserting the first one.
