## Summary

Remove four cases where `aletha init` could mistake an unexpected failure for a missing folder or hook. Unavailable paths and malformed hook files still get the same treatment, and a second run still leaves correctly wired hooks untouched.

## Changes

- `aletha init detect` still names an unavailable root as typed and points to `--root`.
- Setup still considers only real skill folders in sorted order and skips a folder it cannot list.
- A malformed hook command counts as unwired. When setup cannot merge a JSON hook file, it names the file and the fix before writing anything.
- The ratchet no longer allows the four ignored errors. A new recipe explains when to skip a failed read and when to refuse a write.

## After merge

none

## Risks and deviations

Since `735769cd`, other work changed the baseline and both feature maps. All four target counts were still present, with no measured values for those paths. The update lowered only those counts. Both maps already carried the drive date, `2026-12-17`.

## Untested until merge

none
