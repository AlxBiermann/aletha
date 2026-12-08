## Summary

Asked: a check that tells a repository which files `aletha init` wrote from a template are behind
what the installed Aletha renders now, so it can run as a gate row or CI step (#581). New:
`aletha update --check` prints one line per such file (`current`, `will be replaced`,
`changed locally`, `deleted locally`, `will be created`), the counts, and exits 1 when one is
behind. It writes nothing. `aletha update` without `--check` is refused until the writing mode
(#745) exists.

## Changes

- `aletha update --check [--root] [--harness] [--repo] [--cli]`: flags win, else the inputs
  `.aletha/installed.json` records, else `init`'s defaults; the repository is detected fresh.
- Per generator-skill file, hook file, policy, gate config, ratchet config, workflow and
  `AGENTS.md`: its state from the file's SHA-256, the rendering's and the manifest entry; a hook
  file by `init`'s own merge.
- Each `verify-*` skill gets a `not updated:` line naming the skill that writes it and the
  `verify lint` command.
- A manifest that is not JSON or that the reader refuses: `update: .aletha/installed.json: <issue>`,
  exit 1.
- `init`'s renderers moved from `setup/plan.ts` into `setup/render.ts`, shared by both commands;
  `init`'s output is unchanged.
- `docs/architecture/init.md` has a section `aletha update`; new feature map and driver `update`.

## After merge

none

## Risks and deviations

- `setup/steps.ts` also changed its import of `AGENTS_PATH` and `PLUGIN`, which moved to
  `render.ts` with the renderers (Scope named the file only for the `verify-*` name test).
- A policy cannot be rendered without a repository name: with none recorded, given or found in
  the remote, the run is refused as `init` refuses it (`pass --repo`).
- Added to Scope: the feature map `init-detect`, which covers `packages/cli/src/init/index.ts`
  where the command is registered. Dropped from Scope: `fixtures/update/**` (the driver uses
  `fixtures/init/detect/cargo/`).

## Untested until merge

none
