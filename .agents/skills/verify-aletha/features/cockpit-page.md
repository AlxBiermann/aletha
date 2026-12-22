---
covers:
  - "packages/core/src/cockpit-overview*"
  - "packages/core/src/cockpit-html.ts"
  - "packages/core/src/cockpit-style.ts"
  - "packages/cli/src/cockpit/page*"
  - "packages/cli/src/cockpit/files.ts"
  - "packages/cli/src/cockpit/index.ts"
  - "fixtures/cockpit/browser.mjs"
last_verified: 2026-12-22
status: verified
---

# cockpit page

## Sub-features

- `aletha cockpit page --out <file> [--github <file>] [--on <date>] [--ref <ref>]` writes the overview
  as one HTML file: the reached level and the level in force, every criterion with its status and
  measured value in the words of `aletha level`, the demotion rule, seven numbers of
  `metrics summary` with their last value and a line over 30 days, and the number of merged changes as
  context and no goal.
- Every line has a table with the same values. Colours follow the system's light or dark setting, and
  every status is a word too.
- The file has no script and asks for nothing: its policy admits only its own style sheet.

## How to get to it (user POV)

`aletha cockpit page --out overview.html`, then open the file in a browser. With
`--github .aletha/.cache/metrics/github.json` the numbers git cannot give are filled.

## Driving it with the CLI harness

`node .agents/skills/verify-aletha/scripts/drive.mjs cockpit-page` writes the page over twenty merged
changes and opens it in Chromium in light, dark and at 320 pixels. It asserts that the criteria equal
what `aletha level` prints, that there is no console message, request or page wider than its window,
that the keyboard starts at the skip link, that a line's table opens, and that an unknown ref is
refused. Screenshots: `.aletha/.cache/drive/cockpit/overview-<view>.png`.

## Gotchas

- The page uses the level table's smallest sample of 20, so a young repository shows "not measured"
  where `metrics summary` with its default of 1 prints a share.
- A change of the style sheet needs a new `COCKPIT_STYLE_HASH`; without it the browser shows the page
  unstyled, and the test in `page.test.ts` names the hash.
- `aletha cockpit serve` shows the same page with links to its other pages and a button that fetches the
  merged changes again; the file has neither.
