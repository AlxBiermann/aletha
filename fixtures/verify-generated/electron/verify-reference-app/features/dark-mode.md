---
covers:
  - "index.html"
  - "renderer.js"
  - "styles.css"
last_verified: 2026-11-25
status: draft
---

# Dark mode

## Sub-features

- The box "Dark mode" starts unchecked in a new profile.
- Checking it turns the page dark (light text on a dark background); unchecking it turns the page
  light again.
- The setting is kept in the profile: after the app was quit and started again, the box is
  checked and the page is dark from the start.

## How to get to it (user POV)

Start the app (`pnpm run start`). The box "Dark mode" is the last element of the window. Check
it and the page turns dark; quit the app, start it again, and it opens dark.

## Driving it with aletha verify

`aletha verify drive dark-mode` attaches to the running app and asserts in snapshots that the
box starts unchecked, is checked after a click, unchecked after a second and checked after a
third. It takes the screenshot `dark-mode.png` of the dark page and then fails on purpose,
naming the two sub-features it cannot assert. This feature is a draft until a driver can assert
them.

## Gotchas

- The colours cannot be asserted: a snapshot holds roles, names and states, no styles, and no
  action reads a colour. The screenshot shows the dark page to a reviewer and proves nothing to
  the runner.
- The kept setting cannot be asserted: it lives in the `localStorage` of the profile (key
  `dark-mode`, `on` or `off`), every run starts the app once on a new, empty profile, and a
  driver cannot quit the app and start it a second time on the same one. No action loads the
  page again either.
- What is missing: an action that reads a style of an element, and a way to load the page again
  or to start the app again on the profile of the run.
- The page sets the stored value on every start, also to `off`.
