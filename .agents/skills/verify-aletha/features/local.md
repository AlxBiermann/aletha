---
covers:
  - "packages/cli/src/local/**"
last_verified: 2026-12-09
status: verified
---

# local path

## Sub-features

- `aletha local path [--root <dir>]` names the local folder of the repository around the working
  directory (or `--root`): `<home>/<name>-<8 hex>`, `<home>` being `ALETHA_HOME` or `~/.aletha`,
  `<name>` the main work tree's folder name (characters outside `A-Za-z0-9._-` as `-`), the hex
  digits the start of the sha256 of the real path of the git common dir. Every work tree of a
  repository, a linked one included, gets the same folder (`docs/architecture/local-mode.md`).
- The local folder holds `.aletha/policy.json` and the work tree does not: prints the folder's
  absolute path, exit 0.
- The work tree holds `.aletha/policy.json`: one `local:` line saying the repository keeps its
  Aletha files in its work tree, exit 1.
- Neither: one `local:` line saying the repository has no local folder, naming the folder's path
  and `aletha init --local`, exit 1.
- Refused as `local: <problem>`, exit 1: the folder is not in a git work tree; `ALETHA_HOME` is set
  and not an absolute path.
- Writes nothing and creates no folder. The module's `stateRoot` (the work tree with a policy, else
  the local folder with one, else the work tree) is what later commands of local mode read; its
  `index.ts` exports `stateRoot`, `workTreeTop`, `LocalError` and `LocalOptions` for them, and
  `localFolder` for `aletha init --local` (map `init-local`), which creates the folder. The
  first reader is `aletha drive web`'s default output folder (`verify/paths.ts`, map `drive-web`);
  `aletha verify` and `aletha skills lint` read it too (#927).

## How to get to it (user POV)

In any git work tree, run `aletha local path`. During development the command is
`node packages/cli/src/bin.ts local path`. A user in local mode sees one absolute path; anyone else
sees one `local:` line saying why there is none.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs local`. It makes a temp git repository
`app` without Aletha files (one commit, no remote) and a temp `ALETHA_HOME`, computes the folder
the rule names (`app-` and the first 8 hex digits of the sha256 of the real path of `app/.git`)
and asserts: without a local folder exit 1 with the "no local folder" line naming exactly that
folder, and the home not created; after copying `fixtures/policy/valid/.aletha/policy.json` into
that folder, its path with exit 0 from the main work tree's `src/` and from a linked work tree
(`git worktree add`); a relative `ALETHA_HOME` refused naming it; `--root` on a temp folder
outside git refused with "not in a git work tree"; with the policy also in the work tree, the
"keeps its Aletha files in its work tree" line. `git status --porcelain` of the repository stays
empty throughout. Every transcript is printed.

## Gotchas

- The hex digits come from the real path of the common dir: on macOS a temp folder under `/var` is
  `/private/var`, so compute it from `realpath`, never from the path you created.
- The refusal for a relative `ALETHA_HOME` comes before the work tree's policy is looked at, so it
  shows in a repository with tracked Aletha files too; `stateRoot` itself asks neither git nor
  `ALETHA_HOME` when the work tree holds the policy.
- Git runs without the caller's `GIT_*` variables, so a hook's `GIT_DIR` cannot point the key at
  another repository.
