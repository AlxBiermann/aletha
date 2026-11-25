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

- The checkbox "Dark mode" at the bottom of the page starts unchecked in a browser that never
  used the app.
- Checking it turns the page dark (light text on a dark background), unchecking it turns the page
  light again.
- The setting is stored in the browser (`localStorage`, key `dark-mode`, `on` or `off`) and is
  applied again when the page is loaded the next time.

## How to get to it (user POV)

Open the app's address. The checkbox "Dark mode" is the last control on the page, below the todos.

## Driving it with aletha verify

`aletha verify drive dark-mode` opens the page, asserts the unchecked box, checks it, asserts
`checkbox "Dark mode" [checked]`, saves the screenshot `dark-mode-on.png`, unchecks it and asserts
the unchecked box and a console without errors. Then it checks the box again, clicks the counter
once as a mark on the page, reloads the page and asserts a page that was loaded again
(`button "Count: 0"`) with the box still checked.

## Gotchas

- This feature has no recorded pass, and the fault is not in the app: `aletha drive web` has no
  action that reloads a page inside a session. `press ControlOrMeta+r`, `press F5` and the other
  reload keys end with `ok` and leave the page as it is in the headless browser, and a second
  `open` starts a browser with an empty profile, which has no stored setting. The driver's last
  step therefore fails with `Count: 1` still on the page. It is left failing on purpose: switching
  on and off passes, the stored setting is unproven. It passes on the day the driver can reload
  a page or keep a profile between two `open` calls.
- The colours are not in a snapshot. The checked box is what the driver asserts; the dark page
  itself is only in the screenshot, for a person to look at.
- The server renders the box unchecked for everyone; the stored setting is applied by the
  browser's code after the page has loaded. A snapshot right after a load can still show the
  server's unchecked box.
