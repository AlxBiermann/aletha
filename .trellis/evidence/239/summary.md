## Summary

The ticket asked for the first step of showing proof media on a PR: a command that writes down which
screenshots, videos and traces a proof produced. `trellis evidence artifacts P<n>` reads the output
of proof `P<n>`, picks out the `artifact:` lines that `trellis drive web` prints, checks each file
and records the list in that proof's entry of `evidence.json`. Nothing binary is committed: the
files stay in the git-ignored folder the proof wrote them to and are written again whenever the
proof runs again. It works on bundles written by this repo's own `tools/evidence.mjs` without any
change there.

## Changes

- New command `trellis evidence artifacts <P-id>`: prints one line per recorded file, for example `artifact: P1 video .trellis/.cache/drive/demo/walk.webm (2 chapters)`, and replaces an earlier list.
- Only exact `artifact: screenshot|video|trace <path>` lines count; colour codes and Windows line endings are stripped, indented or look-alike lines are ignored, and a file named twice is recorded once.
- Paths are stored relative to the repository and tidied (`./a//b.png` becomes `a/b.png`).
- Refuses, with one line naming the cause and the fix and without touching `evidence.json`: no ticket branch, unknown proof, no artifact lines, absolute or `..` paths, paths leaving the repository through a linked folder, missing files, folders, symbolic links, auto-numbered names such as `screenshot-1.png`, a file another proof already recorded, a wrong extension, files over 25 MiB, and videos without a valid chapter file (the chapter file gets the same file checks before it is read).
- The `evidence` verification drive now also runs a small media proof, records its three files, and checks that the protected Stage 0 reader accepts the result and that its `rerun` keeps the list.
- `docs/architecture.md` describes the new `artifacts[]` contract.

## After merge

none

## Risks and deviations

- The proof fixture writes its tiny media files itself (a 70-byte PNG, a 12-byte WebM header that is not playable, a 22-byte empty zip and a chapter file) instead of copying committed files, so no binary file enters the repository; the ticket was worded accordingly before start.
- The command checks the files only when it runs. A fresh checkout lists files that exist only after the proof has run there again; the next ticket (the HTML page) has to expect that.
- Whether a path is git-ignored is not checked; registered files are expected to live in an ignored folder such as `.trellis/.cache/drive/`.
- `.trellis/baseline.json` was dropped from the ticket's scope before start: the ticket only allowed lowering it, the new code needed no change there, and the entry overlapped another ticket in review.

## Untested until merge

none
