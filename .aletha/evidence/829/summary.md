## Summary

Verify that the gate `aletha init` plans for the Vue reference app checks its single-file components. The original components pass the Vue preset, but a watcher that only writes derived state fails it. The tests edit temporary copies, leaving the app and CLI unchanged.

## Changes

- Check that the planned gate reports the missing baseline and verification maps, then that the ratchet passes without recording any `.vue` findings in the first baseline.
- Add a watcher that doubles the counter into another ref. Require the ratchet to report `src/App.vue: aletha/no-derived-watch 1 > 0 allowed`.
- Check all six lines of `aletha init detect` on the Vue reference app, starting with `stack: vue (dependency vue)`.

## After merge

none

## Risks and deviations

The Vue, Angular and Solid cases share the same checks before and after the edit. Reusing these checks and the existing green ratchet result keeps the test file at 598 counted lines, below the 600-line limit. The repository baseline is unchanged.

## Untested until merge

none
