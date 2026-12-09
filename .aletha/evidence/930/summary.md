## Summary

The ticket asked for `aletha init --local`: set a repository up for local mode without changing a
single file in it. The command now writes the policy, the gate config, an empty correction queue
and the generator skill into the repository's local folder (`ALETHA_HOME` or `~/.aletha`, then
`<name>-<8 hex>`), and leaves the work tree and `.git/config` byte for byte as they were. It
prints the hook command lines the user adds to the harness's user-level hooks by hand.

## Changes

- `aletha init --local [--root <dir>] [--base <ref>] [--cli <command line>]` prints the detection
  lines, `local folder: <path>`, one `created:` or `kept:` line per path relative to that folder,
  `init: <a> created, 0 updated, <c> kept` and three next steps (hook commands with `--local` per
  harness, the generator skill with `verify lint` in the local folder, `gate run`).
- New pure module `packages/core/src/init-local.ts`: `localPolicy({ base })` (tracker `local`, no
  `board`, the base, `initialPolicy`'s branch prefix, WIP 1, protected paths, auto-merge off) and
  `localGateConfig` (script rows `lint`, `typecheck`, `test`, then `skills`, `corrections`,
  `feature-map`, `evidence`; no ratchet, no `map-drift`).
- Base: `--base`, else the local ref `refs/remotes/origin/HEAD` points to when it resolves, else
  `refs/heads/<current branch>`; a detached `HEAD` without `origin/HEAD` is refused naming
  `--base`. Nothing is fetched.
- Refused before anything is written, `ALETHA_HOME` included: a work tree with
  `.aletha/policy.json`, `--repo`, `--harness`, a bad `--cli` or `--base`, a `--root` that is not
  the top of a git work tree, a relative `ALETHA_HOME` or one that puts the local folder inside
  the work tree; an existing policy or gate config in the
  local folder that the reader refuses. `--base` without `--local` is refused.
- Writing reuses `init`'s planners and write rules (`planGenerator`, `planFile`,
  `readerRefusals`, `applyPlan`) with the local folder as root; a second run reports `0 created`.
- Driver `init-local` and its feature map drive the three reference fixtures; docs in
  `docs/architecture/init.md` (section "`init --local`") and `local-mode.md`.

## After merge

none

## Risks and deviations

- Files outside the ticket's Scope, each a small change: `packages/cli/src/local/index.ts`
  re-exports `localFolder`; `packages/cli/src/init/setup/plan.ts` exports `planFile`,
  `planGenerator`, `readerRefusals` and the `Planned` type so `init --local` reuses them; the map
  `features/local.md` says so (re-driven). The maps `features/init.md` and `features/init-detect.md`
  got one content line each about `--local` (their Scope lines named only `last_verified`).
- `localPolicy` takes the branch prefix and the other defaults from `initialPolicy`, called with a
  placeholder repository whose `board` is dropped, so the branch-prefix literal stays in its one
  exempt file.
- The edit-hook command lines are printed for Claude Code and omp although the local gate config
  has no row with an `edit` command yet (the ticket asks for them); the edit hook then runs
  nothing until such a row exists.

- The hook command lines of next step 1 use `hook stop|edit --local`, which #926 adds: until #926
  is merged, the CLI refuses `--local` as an unknown option, so a hook entry added by hand from
  these lines fails in every session. Add them only once #926 is merged.

## Untested until merge

- The printed hook command lines against `hook stop|edit --local` (#926, not merged yet).
