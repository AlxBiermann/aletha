---
covers:
  - "packages/core/src/cockpit-html.ts"
  - "packages/core/src/cockpit-style.ts"
  - "packages/core/src/cockpit-forms.ts"
  - "packages/core/src/cockpit-overview.ts"
  - "packages/core/src/cockpit-queue-page.ts"
  - "packages/core/src/cockpit-review.ts"
  - "packages/cli/src/cockpit/serve-pages.ts"
last_verified: 2026-12-22
status: verified
---

# cockpit accessibility

## Sub-features

- Every page, both dialogs and a refusal of `aletha cockpit serve` have no finding of axe-core for WCAG
  2.1 A and AA, in the light and the dark scheme, at 1280 and 320 pixels.
- The way from the queue to a sent approval works by keyboard alone. In both schemes every stop has a focus outline
  with a contrast of at least 3:1, a
  dialog takes the focus, holds it and gives it back on Escape, and the outcome is announced.

## How to get to it (user POV)

`aletha cockpit serve`, then use the cockpit with the keyboard, a screen reader or a narrow window.

## Driving it with the CLI harness

`node .agents/skills/verify-aletha/scripts/drive.mjs cockpit-accessibility` opens the running cockpit in
Chromium, against a GitHub stub. `--plant contrast` after the name puts one unreadable heading into each
page: the drive then exits 1 and prints `color-contrast`. Screenshots:
`.aletha/.cache/drive/cockpit/a11y-<page>-<view>.png`.

## Gotchas

- axe does not judge reading order or whether a text is understandable. `docs/architecture/cockpit.md`,
  "Accessibility", has the list for a person.
- The dialogs open without a script (`command="show-modal"`): an older browser shows buttons that do
  nothing.
