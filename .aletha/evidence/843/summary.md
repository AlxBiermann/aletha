## Summary

The Solid reference app now has a verification skill with three recorded Chromium runs. The
installed generator used a fresh copy of the fixture's tracked files, without hints from other
skills. The generated folder was copied unchanged. Neither the fixture nor the generator needed
a change.

## Changes

- `counter` checks two increments and a reset on reload.
- `todos` checks empty submission, recovery with Add, row order after Enter and reset on reload.
- `dark-mode` checks the checkbox and both page colours before and after reloading each theme.
- The reference fixture guide gives the commands to install, build and drive the Solid app.

## After merge

none

## Risks and deviations

Run one drive at a time per checkout. Vite refused a concurrent preview even with a free port;
`dark-mode` passed on its own. CI checks the run records, not the local browser sessions.

## Untested until merge

none
