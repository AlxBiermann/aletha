## Summary

Verify that `aletha init` applies the Solid preset to the Solid reference app. The new tests run the planned gate on fresh copies and show that the ratchet rejects a new derived effect. The app already passes the preset, so neither the app nor the CLI changes.

## Changes

- Run the same planned gate on Solid as on the Vite React, Next and Electron reference apps, with an isolated copy for each test.
- Check that the ratchet passes at baseline, then reports `src/App.jsx: aletha/no-derived-create-effect 1 > 0 allowed` when a `createEffect` only copies a prop into a signal.
- Check all six lines of `aletha init detect` on the Solid reference app, starting with `stack: solid (dependency solid-js)`.

## After merge

none

## Risks and deviations

none

## Untested until merge

none
