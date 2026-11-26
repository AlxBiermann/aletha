## Summary

The generator skill that `aletha verify install` ships still told an agent that no action loads a page again and that no driver can assert a colour, although `aletha drive web reload` and `style` exist since PR #496. Its web reference now names both actions and says how to use them, from what the CLI did when I ran it. As the proof that the text works, the `dark-mode` feature of the generated Vite/React skill was written again by following the new text and is now verified: the skill has three verified features instead of two. Nothing changes in the CLI itself.

## Changes

- `references/web.md` of the generator lists `reload` and `style <target> <property>` in its action table and says what a reload keeps and resets, that `press F5` and a second `open` are no reload, that `style` prints a computed value (`#1a1a1a` comes out as `rgb(26, 26, 26)`), which element to read, and that a custom property needs `--` before the arguments.
- The same file says three more things that were measured: a snapshot trims and collapses blanks in every text; the session's output directory is at the top of the git repository that holds the app's root; `video chapter` adds one console error per chapter in a page whose Content-Security-Policy allows no inline styles.
- `references/electron.md` points to `web.md` for the `video chapter` error instead of repeating it.
- `fixtures/verify-generated/vite-react/verify-reference-app/`: the `dark-mode` driver switches the mode on and off, reads background and text colour with `style` and reloads twice; its map is verified and has a run record. `SKILL.md` there no longer calls `dark-mode` a draft and names the driver's helper. The files and records of `counter` and `todos` and `app.mjs` are unchanged.
- `docs/architecture/reference-fixtures.md` and the feature map `verify-install` say the same; `verify-install` was driven again.

## After merge

none

## Risks and deviations

- The Next.js and the Electron generated skills keep their `dark-mode` drafts and still say that `aletha drive web` cannot reload or read a colour. No ticket was filed for them; the orchestrator decides.
- In the generated Vite/React skill, `features/counter.md` and `features/todos.md` still say in their Gotchas that `aletha drive web` cannot load the page again. That is no longer true, but both files had to stay byte for byte (an edit makes the feature's record stale and needs a new recorded drive).
- One point of the hand-over from #374 could not be reproduced as it was reported ("with `--root` the output directory is under the directory `aletha` runs in"). Measured in three scratch folders, with `aletha` called from a fourth: the directory was at the top of the git repository that holds the root, and in the root itself when no folder above has a `.git`; never in the calling folder. The reference says what was measured. In #374 the calling folder was that repository top, which looks the same.
- The Content-Security-Policy error was measured with the policy in a `meta` tag of a page served over http, not with a response header and not on Electron again; the reference says so.
- `reload` and `style` were not run again on an attached Electron app for this ticket (`docs/architecture/drive.md` records that #219 did); `references/electron.md` still lists the actions that #374 ran and does not name the two.
- The template's `SKILL.md` did not change: its step 3 names neither a reload nor a colour. Its two Scope lines (`SKILL.md`, the `verify-install` driver) were dropped before `start`, and Scope gained `references/electron.md`, the four files of the generated skill and `docs/architecture/reference-fixtures.md`; a criterion P4 was added for the generated skill, all before `start`.
- Where following the new text literally still left a guess, the text was changed, not only the output: (1) the example's `web` function puts `--session` last, which fails for a custom property (`error: too many arguments for 'style'`); the `style` paragraph now says that this one call goes to `ctx.aletha` directly with the options before `--`. (2) A hex colour from the stylesheet never matches what `style` prints; the paragraph says to run the call by hand in both states and assert what it printed. Nothing else had to be guessed for `dark-mode`: the first recorded drive passed.
- How the feature was generated: the tracked files of `fixtures/reference/vite-react/` in a folder outside this repo as a fresh git repository, its install and build, the committed generated skill copied in, `aletha verify install` from this branch, then driver and map of `dark-mode` written from the installed `SKILL.md` and `references/web.md`, `verify lint`, `verify doctor`, `verify drive dark-mode --record`. The same agent that wrote the reference did this, so it was no cold read. The copy's `.gitignore` line `.aletha/.cache/` is not part of the committed output.
- The storage key (`dark-mode`, `on` or `off`) is no sub-feature of the map any more: no driver reads `localStorage`. It is in the map's Gotchas, and the sub-feature is what a user sees after a reload.

## Untested until merge

- No drive of the generated skill runs in CI: the gate only lints the folder and its records. The recorded pass of `dark-mode` was on macOS with Playwright 1.65.1.
