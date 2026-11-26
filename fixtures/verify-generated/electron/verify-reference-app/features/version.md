---
covers:
  - "main.js"
  - "preload.cjs"
  - "renderer.js"
  - "index.html"
last_verified: 2026-11-25
status: verified
---

# Version from the main process

## Sub-features

- The line under the heading shows `Electron` and the version of the Electron the app runs on.
  The page has no Node and cannot know it: it calls `window.app.version()`, which the preload
  script exposes, and the main process answers over IPC (`app:version` in `main.js`).
- The page finishes starting only after that answer: it then logs `reference app ready`, and no
  error.

## How to get to it (user POV)

Start the app (`pnpm run start`). The line directly under the heading "Aletha reference app"
reads, for example, `Electron 45.4.1`. There is nothing to click.

## Driving it with aletha verify

`aletha verify drive version` reads the version of the installed `electron` package from
`node_modules/electron/package.json`, attaches to the running app, reads the one paragraph line
of a snapshot and fails unless its whole text is `Electron` and that version. Then it asserts
`reference app ready` in `console info` and `Errors: 0` in `console error`, and takes the
screenshot `version.png`.

## Gotchas

- The main process is not driven: no session reaches it. Its answer is asserted where it arrives,
  in the page. An answer that never came would leave the line empty and the ready message
  missing, because the page waits for the answer before it logs it.
- The main process answers only its own window's top frame; the call is not reachable from
  outside the page, and no `drive web` action runs code in the page.
- The expected version is read from the installed package, not written into the driver, so an
  Electron update needs no change here.
- The ready message was logged before the driver attached; `console` lists it all the same.
