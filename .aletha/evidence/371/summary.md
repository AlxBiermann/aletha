## Summary

V-1 needs a repo interview that writes a `verify-<app>` skill. The interview is now a skill text that ships with the CLI, and `aletha verify install` puts it into a repository as `.agents/skills/create-verification-skill/`. A coding harness that follows it interviews the repo, generates the verify skill, seeds three to five features and proves them with the existing `aletha verify` commands. Nothing changes for this repo's own agents: the text lies under `packages/` and is not offered to them as a skill.

## Changes

- New command `aletha verify install [--root <dir>]`: copies the generator skill into the root's `.agents/skills/` and prints `installed: .agents/skills/create-verification-skill (3 files)`.
- It never overwrites: an existing folder, file or link of that name is refused with exit 1 and left as it is; a copy that fails halfway removes what it wrote.
- The generator's `SKILL.md`: five steps (interview, generate with `aletha verify new`, seed the feature map, prove, hand over). It ends with `aletha verify drive <feature> --record`, then `aletha verify lint <dir> --require-verified`, and tells the agent to commit the run records. A new map is written as `status: draft`; the text never tells the agent to write `status: verified` or to change `status` later.
- `references/web.md`: how a driver uses `aletha drive web` (session, actions, handles, assertions that stay stable, screenshots, video, trace), and that the agent adds `.aletha/.cache/` to the repository's `.gitignore` when it is not ignored yet.
- `references/no-driver.md`: what to write for a surface Aletha cannot drive (terminal UI, mobile app, and a desktop app while the folder holds no reference for its framework); the skill stays a draft and says why.
- `SKILL.md` finds its references by rule, so a later ticket adds `references/next.md` or `references/electron.md` as a new file and edits nothing else; the test and the drive count the files in the folder.
- The `verify-aletha` skill drives the new command (`verify-install`); `docs/architecture/verify-skill.md` has a section on it, and the module map's Verify row names it.

## After merge

none

## Risks and deviations

- Proof criteria were tightened before `start`: P4 also asks for `--require-verified` and `run.json`; P8 and P9 are new (the installed skill passes `aletha skills lint`, and the lint refuses it under another folder name); the static gate moved to P10.
- The generator's text was checked against the fixture skill `fixtures/verify-skill/verify-ok` and the web fixture, not by a full generation on a real app. That is the job of #372 to #374, which may correct the text.
- Three limits of the runner that the text works around and that no ticket covers yet: `launch` must resolve to an http(s) address, so a terminal UI or a plain command-line tool can never get a passing drive; `ctx.run` takes no environment, so the text says to pass values as arguments; `aletha drive web` has no action that waits, so `references/web.md` describes a bounded loop of snapshots for results that arrive late.
- The promoted bundle `tools/vendor/aletha.mjs` does not have the command until the next promote, and without the template beside it the command refuses naming the missing folder (#30 ships templates in a build).
- The module map's Verify cell keeps its exact width (the new note in brackets is as long as the old one), so Prettier did not re-pad the table and other tickets' rows are untouched.
- The unit test for a copy that fails halfway makes a template file unreadable and is skipped when run as the superuser.
- Two optional review notes on the generator's text are left for #372, which owns that text and generates from it next: `references/web.md` does not say that `git check-ignore` exits 128 outside a git repository, and step 5 of `SKILL.md` has no bullet for a change outside the skill folder (the `.gitignore` line).

## Untested until merge

- The tests and proofs ran on macOS only; no Linux runner has run them.
- No coding harness has followed the installed skill on a real repository yet.
