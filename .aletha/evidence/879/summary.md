## Summary

The ticket asked that every verifier package the CLI bundles reaches a repository with the generator skill. `aletha verify install`, `aletha init` and `aletha update` now write the reference of each bundled verifier as `references/<id>.md` next to the template's files. The list of bundled verifiers is still empty, so a user of the repo sees no difference until #880 adds the first package.

## Changes

- New `VERIFIERS` list in `packages/cli/src/verify-skill/verifiers.ts`: the verifier packages the CLI bundles, empty for now.
- `aletha verify install` writes the template's files plus each verifier's reference as `references/<id>.md`, byte for byte in UTF-8, and counts them in its `installed: … (<n> files)` line.
- A verifier whose reference is also a template file, one listed twice, or one the schema refuses stops the install before anything is written, with one `verify install: <problem>; nothing written` line per problem and exit 1. The other refusals keep their wording and order.
- `generatorTemplate()` lists the same files, so `aletha init` and `aletha update` record and compare the references too.
- The `verify-install` drive expects the template's files plus the bundled verifiers' references; its feature map and `docs/architecture/verify-skill.md` say where the references come from.

## After merge

none

## Risks and deviations

- `generatorTemplate()` throws when the bundled verifiers collide with the template; a test (P4) keeps the bundled list from colliding, so `init` and `update` never meet it.
- The two existing CLI tests of `aletha verify install` now take the expected files from `generatorTemplate()` instead of the template folder alone, so they keep passing once `VERIFIERS` is filled.

## Untested until merge

none
