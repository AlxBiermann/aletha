## Summary

Local mode (#918) needs one answer to "where are this work tree's Aletha files". This adds the CLI
module `packages/cli/src/local/` with that answer (`localFolder`, `stateRoot`) and its first user,
`aletha local path`. A repository with tracked Aletha files behaves as before; nothing else in the
CLI reads the state root yet.

## Changes

- `aletha local path [--root <dir>]` prints the repository's local folder
  (`$ALETHA_HOME` or `~/.aletha`, then `<name>-<8 hex>`), the same from every work tree of the
  repository, and exits 0 when that folder holds `.aletha/policy.json`.
- It exits 1 with one `local:` line when the work tree keeps its own `.aletha/policy.json`, when
  there is no local folder (naming its path and `aletha init --local`), outside a git work tree,
  and for a relative `ALETHA_HOME`. It writes nothing.
- `stateRoot` (work tree with a policy, else local folder with one, else work tree) never asks git
  when the work tree holds the policy.
- New feature map and driver `local` in the `verify-aletha` skill; `module-map.md` and
  `local-mode.md` name the module.

## After merge

none

## Risks and deviations

- `localFolder` and `stateRoot` are not re-exported from `local/index.ts` yet: the `dead-code`
  check refuses exports only tests use. The ticket that first reads the state root adds that line.
- `program.ts` gets two lines (import and registration) for the one command.

## Untested until merge

none
