## Summary

Vue now has the same reference app as Vite/React, in a separate workspace. Contributors can build it, run the preview smoke and drive the production app in Chromium without adding Vue to the root install.

## Changes

- The Vue counter, todo form and dark-mode switch live in two JavaScript single-file components.
- `pnpm --dir fixtures/reference/vue install --frozen-lockfile --ignore-scripts` installs the fixture. None of the 62 locked packages has an install script or a root `binding.gyp`.
- `pnpm --dir fixtures/reference/vue run smoke` builds the app and checks the title on a temporary loopback server. Without the install it names the command to run.
- `node .agents/skills/verify-aletha/scripts/drive.mjs reference-vue` passed locally, including empty input, Enter and Add, and dark mode across a reload.
- Both Vue jobs passed on [PR #1054’s fixture run](https://github.com/AlxBiermann/aletha/actions/runs/50107860613): [fixtures (vue)](https://github.com/AlxBiermann/aletha/actions/runs/50107860613/job/154496717618) in 17 seconds and [audit (vue)](https://github.com/AlxBiermann/aletha/actions/runs/50107860613/job/154496717569) in 24 seconds.

## After merge

none

## Risks and deviations

The manifest, lockfile and workspace file require owner review. The browser drive runs locally because the offline proof runner has no fixture install. The shared architecture overview still describes JSX; the new Vue bullet documents the `.vue` exception, as the ticket limits the shared edit to that bullet.

## Untested until merge

none
