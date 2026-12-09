## Summary

In local mode a repository's skills live in its local folder (`~/.aletha/<repo>/.agents/skills/`), not in the repository. Until now `aletha verify` and `aletha skills lint` only looked in the repository. Now, in a repository whose Aletha files are in its local folder, `aletha verify install`, `verify new`, `verify list|doctor|drive|cleanup` and `aletha skills lint` use the local folder's skills by default. A repository that keeps `.aletha/policy.json` in its work tree behaves exactly as before, and so does every command given `--root`, `--skill` or a directory.

## Changes

- `aletha verify install` and `aletha verify new <app>` write into the local folder and name it by its absolute path in `installed:`, `created:` and their refusals; the repository's `git status` stays empty.
- `aletha verify list|doctor|drive|cleanup` without `--skill` and `--root` take the local folder's only `verify-*` skill; the app still runs in the repository, and `drive --record` writes the record next to the map in the local folder.
- `aletha skills lint` without arguments lints the local folder's skills from anywhere in the repository, with absolute paths; a skill that links out of the local folder is refused.
- A relative `ALETHA_HOME` is refused by these commands in a repository without Aletha files, with the same line as `aletha local path`.
- The generator skill `create-verification-skill` gets a section "Local mode": where the skill folder is, that nothing is committed, and that `covers` globs stay paths of the repository.
- The drivers `verify-new` and `verify-drive` get a local-mode case; `docs/architecture/verify-skill.md` and `local-mode.md` describe it.

## After merge

none

## Risks and deviations

- `packages/cli/src/local/index.ts` is outside this ticket's Scope: it gets one re-export line (`LocalError`, `stateRoot`, `workTreeTop`), since modules import each other only through `index.ts`. Another local-mode ticket may add a similar line; a merge keeps both names. Its feature map `.agents/skills/verify-aletha/features/local.md`, also outside Scope, gets one sentence on those exports, since the drift check requires the map to change with the file.
- `verify cleanup` uses the same skill lookup as `list`, `doctor` and `drive`, so it also defaults to the local folder's skill; the ticket names only the other three.
- Until #928 lands, `aletha verify drive` still writes browser output to `.aletha/.cache/drive/` in the repository, which shows up as untracked; the `verify-drive` local case therefore checks that no `.agents` folder appears in the repository, not that `git status` is empty.

## Untested until merge

none
