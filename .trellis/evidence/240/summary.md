## Summary

The ticket asked for the second step of showing proof media on a PR: one HTML file that a reviewer
opens in a browser to watch a ticket's videos, read their chapters, look at the screenshots and
download the traces. `trellis evidence page` builds that file from the files a ticket registered
with `trellis evidence artifacts`. The page carries everything inside it, runs no script and loads
nothing from anywhere, so it can be uploaded as one file by the next ticket (#241) and opened
straight from the PR. A ticket without screenshots or videos gets no page.

## Changes

- New command `trellis evidence page`: writes `.trellis/.cache/evidence/<N>/evidence-<N>.html` (not committed) and prints `page: <path>`; with nothing registered it prints `page: none (no run registered artifacts)` and writes nothing.
- The page shows the issue and commit, then per proof its claim, command and exit code, each video with its chapter list (approximate times), each screenshot, and each trace as a download with the `npx playwright show-trace` line to open it; proofs without media are named in one line at the top.
- Safe to open: no script, every picture and video embedded in the file, a strict Content-Security-Policy, and every text from the repository shown as plain text, so a claim containing HTML cannot change the page.
- It checks the registered files again when it builds, because CI builds it later on another machine: missing, unreadable, moved behind a link, wrong file type, listed twice, too large (25 MiB per file, 50 MiB per page), or a video whose chapter file is broken; each refusal is one line naming the proof, the file and the fix, and the first problem in proof order is the one reported.
- A refused or empty build also deletes a page left from an earlier build, so a stale page can never be uploaded.
- The same inputs give the same file byte for byte.
- The feature playbook for agents now says: give UI proof media fixed names, register them, then build and look at the page.

## After merge

none

## Risks and deviations

- Chapters cannot be clicked to jump in the video: that needs a script, which the page must not have. The chapter list shows the times and the reader drags the video's timeline there; the titles also appear inside the video.
- The size limits count the files' own bytes; embedding makes them about a third larger, so the largest possible page is about 67 MiB. A page with one 7-second drive video (81 KB) was 110 KB, measured by hand with `trellis drive web`, and that video played in headless Chromium from the page without any network request. Not a proof in the PR: the drive uses tiny made-up media files.
- Before start I tightened the ticket: proofs without media are listed by id rather than left out, the trace hint uses the downloaded file name, the file-type check by first bytes and the removal of an old page on refusal were added, and `.trellis/baseline.json` was dropped from the scope (only lowering was allowed and it overlapped a ticket in review).
- After start one criterion was worded more precisely: P1 said the page contains no `http`, but the Content-Security-Policy tag itself is written `http-equiv`; P1 now says no `http:` or `https:`.

## Untested until merge

- Whether GitHub serves the uploaded page with headers that still allow the embedded video and the trace download is #241's to find out.
