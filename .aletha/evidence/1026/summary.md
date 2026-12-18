## Summary

Keep `aletha drive web` diagnostics distinct when an app sends a malformed reply, Playwright is missing or a session fails to start. Ticket #1026 removes seven swallowed errors without changing the commands, their expected output or the tests. Closing an attached session still leaves the app running.

## Changes

- Malformed DevTools, style and metrics replies keep their own refusal messages, not a browser install hint.
- Session resets discard unreadable recording state but keep files inside a nonempty directory.
- Failed starts still remove the config and newly created empty directories, even if Playwright cannot run the cleanup command. An I/O failure during cleanup no longer hides the start diagnostic.
- The ratchet update lowered exactly the seven listed counts to zero. There was no target drift. Both feature maps have fresh verification dates, and the refactoring guide has a new recipe.

## After merge

none

## Risks and deviations

The clean CI job installs Chromium but not the standalone Electron fixture. Following `docs/architecture/drive.md` and #459, the real Electron drive remains mandatory locally. [The App's transcript on #1026](https://github.com/AlxBiermann/aletha/issues/1026#issuecomment-7833681912) records `node .agents/skills/verify-aletha/scripts/drive.mjs drive-electron` on `69f33c983b` exiting 0, including a live process and an HTTP 200 after close. The amended P4 checks refusal without the install. P9–P11 check the driver contract and listing, map coverage and four attach cases. P5 still drives real Chromium in CI.

## Untested until merge

none
