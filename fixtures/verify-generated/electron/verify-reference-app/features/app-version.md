---
covers:
  - main.js
  - preload.cjs
  - renderer.js
  - index.html
last_verified: 2026-11-26
status: verified
---

# App version

## Sub-features

- The window shows the version of Electron the app runs on, `Electron <version>`, as the main
  process answers it.
- The page asks again and shows it again when it loads again.

## How to get to it (user POV)

The line under the heading `Aletha reference app` at the top of the window reads, for example,
`Electron 45.4.1`.

## Driving it with aletha verify

`drivers/app-version.mjs` reads the installed version from `node_modules/electron/package.json`,
attaches to the app and asserts a paragraph that reads exactly `Electron <version>`, and the
console line `reference app ready` that the page logs only after the main process answered. It
reloads the page and asserts the version again, saves the screenshot `app-version`, and ends with
`console error` and `Errors: 0`.

## Gotchas

- This is the app's main-process part. `index.html` holds an empty `<p id="version">`; the page
  fills it with `window.app.version()`, which the preload (`preload.cjs`) exposes and the main
  process (`main.js`, IPC channel `app:version`) answers with `process.versions.electron`. The
  page is the only place a driver sees the answer.
- The main process answers only the top frame of its own window; any other sender gets an error.
  A driver has no way to send from another frame, so that is not driven.
- The page shows its version only once the answer arrived, which `attach` already waited for in
  every run so far: the first snapshot after it showed the version.
