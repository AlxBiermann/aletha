---
covers:
  - "packages/cli/src/cockpit/serve*"
  - "packages/cli/src/cockpit/session.ts"
  - "packages/cli/src/cockpit/reply.ts"
  - "packages/cli/src/cockpit/repository.ts"
  - "packages/cli/src/cockpit/index.ts"
  - "packages/core/src/cockpit-forms.ts"
  - "packages/core/src/cockpit-html.ts"
  - "fixtures/cockpit/live.ts"
  - "fixtures/cockpit/served.mjs"
last_verified: 2026-12-22
status: verified
---

# cockpit serve

## Sub-features

- `aletha cockpit serve [--port <port>] [--api-url <url>] [--media <checkout>]` binds 127.0.0.1 and
  prints an address with a random key. The first browser that opens it gets the session; the key is
  spent then.
- Pages: the queue, an evidence view per pull request, the overview. Screenshots and videos of the head
  that is checked out are served by index, with byte ranges, so a video can be seeked.
- A page never asks GitHub. A button fetches the open pull requests again, another on the overview the
  merged ones. A sampled change is recorded with a form.
- Refused, each with a status and one sentence: another `Host`, no session cookie, a form without the
  session's token or from another origin, any other method or address.
- Without `GITHUB_TOKEN` and `GH_TOKEN` it shows the pages and offers nothing that needs GitHub. The token
  is on no page, in no line and in no file.
- Ctrl-C closes the port and exits 0; a review on its way to GitHub is waited for, one not sent yet is
  not sent. A `--media` folder that is no checkout is refused at the start. A port that is taken or below 1024 is refused at the start.

## How to get to it (user POV)

`aletha cockpit serve` in a checkout with `GITHUB_TOKEN` set, then open the printed address in a browser.

## Driving it with the CLI harness

`node .agents/skills/verify-aletha/scripts/drive.mjs cockpit-serve` starts the real command in a clone
with nine open pull requests, against a GitHub stub on loopback, and opens it in Chromium. It asserts the
queue, a video that loads and seeks, the overview, a fetch by button that shows a changed title, and the
refusals above. A page on another port of the machine, in the same browser, can neither send a form nor
frame the cockpit. Last it sends Ctrl-C and finds the port closed. Screenshots:
`.aletha/.cache/drive/cockpit/serve-<view>.png`.

## Gotchas

- `localhost` is refused: open the address as printed.
- Opening the address in a second browser, or after a link preview has fetched it, is refused: the key is
  spent. Start it again.
- Media are shown only for the head that is checked out here or in a `--media` checkout.
