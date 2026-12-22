---
covers:
  - "packages/core/src/cockpit-review*"
  - "packages/core/src/cockpit-queue-page.ts"
  - "packages/core/src/cockpit-html.ts"
  - "packages/core/src/cockpit-style.ts"
  - "packages/cli/src/cockpit/review*"
  - "packages/cli/src/cockpit/repository.ts"
  - "packages/cli/src/cockpit/files.ts"
  - "packages/cli/src/cockpit/index.ts"
  - "fixtures/cockpit/browser.mjs"
  - "fixtures/cockpit/media/**"
  - "fixtures/cockpit/scene.ts"
last_verified: 2026-12-22
status: verified
---

# cockpit review

## Sub-features

- `aletha cockpit review --out <folder> [--open <file>] [--github <file>] [--on <date>] [--media <checkout>]…`
  writes `queue.html` and one `pull-<n>.html` per pull request of the queue, and removes the views of
  an earlier run. Offline; it approves nothing.
- The queue page shows the items of `cockpit queue` and the open samples of `cockpit sample`.
- The evidence view shows a pull request without its diff: what is missing first, or else that it can
  be decided; the author's summary; each frozen criterion with claim, command, exit code, media and
  transcript (the end open, the rest folded); the independent review; the checks; the changed paths
  and who decides about them. The diff is a link.
- Media are shown only from a checkout that has exactly this head checked out: the one the command
  runs in, or one named with `--media`. Otherwise the page says where they are.
- Text of a pull request stays text: no element, link or handler comes from it, and control and
  direction characters are shown as `\u{…}`.

## How to get to it (user POV)

`aletha cockpit fetch`, the `git fetch` line of `aletha cockpit queue`, then
`aletha cockpit review --out .aletha/.cache/cockpit/pages` and open `queue.html` there.

## Driving it with the CLI harness

`node .agents/skills/verify-aletha/scripts/drive.mjs cockpit-review` builds the clone of
`fixtures/cockpit/scene.ts` with the head of #11 checked out and opens four pages in Chromium in
light, dark and at 320 pixels: the queue in its order, #11 with a video that loads and does not play
by itself, a screenshot and an unfolding transcript, #12 with three missing points and no offer, and
#16 whose hostile text adds no element or link. Any console message, dialog, request or page wider
than its window fails. Screenshots: `.aletha/.cache/drive/cockpit/<page>-<view>.png`.

## Gotchas

- The media files are git-ignored, so a checkout of another branch may hold a file of the same name;
  that is why the head must match exactly.
- One registered file that is missing or no PNG or WebM file hides all media of that pull request, and
  the page names the file: the rules are those of `aletha evidence page`.
- These files only show. The same views in `aletha cockpit serve` have the forms that approve or ask for
  changes in place of the link to GitHub.
