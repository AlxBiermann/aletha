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
  file by `init`'s own merge. A symlinked `AGENTS.md`, which `init` keeps, is `changed locally`
  and not behind.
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

- Scope widened in the issue: `setup/steps.ts` also exports `SKILLS` and imports `AGENTS_PATH`
  and `PLUGIN` from `render.ts`; `setup/installed.ts` exports `hashOf` so `update` hashes as the
  manifest does; the feature map `init-detect` covers `packages/cli/src/init/index.ts`, where the
  command is registered. Dropped from Scope: `fixtures/update/**` (the driver uses
  `fixtures/init/detect/cargo/`).
- Without a repository name from a flag, the manifest or the remote, the policy renders with the
  repository the existing policy names; only without a readable policy is the run refused, as
  `init` refuses it (`pass --repo`).

## Untested until merge

none
