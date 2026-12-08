## Summary

The `AGENTS.md` that `aletha init` writes told agents only how to lower the ratchet's baseline.
that changes the ratchet config, the root `package.json` or its lockfile. On a root with `package.json` the
that changes the ratchet config, `package.json` or a lockfile. On a root with `package.json` the
written text now names the `admit` command and that rule, so an agent learns it before the row
turns red. Roots without ESLint (no `ratchet` row) get the same text as before.

## Changes

- The rules of the written `AGENTS.md` (and of the text `init` prints for a kept one) name the
  admit command (`ratchetCommands(…).admit`) and say the gate accepts admitted counts only in a
  change to `eslint.config.ratchet.mjs`, the root `package.json` or its pnpm, npm, Yarn or Bun
  lockfile, which the code owner merges.
- A root without `package.json` keeps today's text byte for byte.
- A repository set up earlier gets the new text through `aletha update`, like any template change.
- The `init` driver checks the new lines on the reference fixtures and that a root without
  `package.json` names no `admit`; the feature map and `docs/architecture/init.md` say so.

## After merge

none

## Risks and deviations

none

## Untested until merge

none
