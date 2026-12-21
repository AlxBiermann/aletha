---
covers:
  - index.html
  - renderer.js
  - preload.cjs
  - main.js
  - package.json
  - pnpm-lock.yaml
last_verified: 2026-12-21
status: verified
---

# Electron version

## Sub-features

- The window shows, below the title, the version of the Electron it runs on.
- The version is there again when the page loads again.

## How to get to it (user POV)

Start the app. The line `Electron` with a version number is directly below the title
`Aletha reference app`.

## Driving it with aletha verify

The driver attaches to the running app, reads the line below the title and compares it with the
version in `node_modules/electron/package.json`, the Electron the repository installed. It saves
the screenshot `electron-version`, counts one, reloads the page, sees the counter at `Count: 0`
and compares the line again. It asserts that the console holds no error.

## Gotchas

- The page does not know the version: it asks the main process through the one call the preload
  exposes (`window.app.version()`, answered in `main.js` for `app:version`). This is the only
  feature that shows whether preload and main process work.
- The answer can arrive after the page loaded, and the line is empty until then. The driver takes
  up to ten snapshots until the line has a text; every run so far had it in the first one.
- The version is that of the installed Electron, so the driver holds no number, and an update of
  Electron needs no change here.
