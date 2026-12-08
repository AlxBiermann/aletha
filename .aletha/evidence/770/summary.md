## Summary

#766 taught the generator template to name the pair `aletha evidence run P1 …`, then
`aletha evidence artifacts P1`, but the verify skills committed as fixtures still named only
`aletha evidence run`, so an agent copying them learned the old flow. Their Evidence sections now
name both commands as the template now words them for their repository, and the `verify-lint`
drive checks the line numbers of `verify-ok/SKILL.md` where they moved to.

## Changes

- `fixtures/verify-skill/verify-ok/SKILL.md` captures a drive with the template's sentence:
  "Capture a drive as a proof, then register the files it wrote (each with a fixed `--name`):
  `aletha evidence run P1 …`, then `aletha evidence artifacts P1`."
- The three skills under `fixtures/verify-generated/` (`next`, `vite-react`, `electron`) now say
  their repository has no `.aletha/policy.json`, so neither `aletha evidence run` nor
  `aletha evidence artifacts` is used there and a drive's proof is its transcript and run record:
  the template keeps the pair only where that policy file exists, and their reference fixtures
  have none.
- The `verify-lint` driver expects `verify-ok/SKILL.md:35` for a removed `## Cleanup` and `:40`
  for an appended placeholder (was `:34` and `:39`); `:3` is unchanged.
- `docs/architecture/reference-fixtures.md` records the exception: generated skills are otherwise
  never edited, but a change of the commands the template's Evidence section names is copied into
  the committed `SKILL.md` files by hand, since no run record binds `SKILL.md`.

## After merge

none

## Risks and deviations

- The generated skills were edited by hand, not generated again by a cold agent run: only their
  Evidence sentences change, `SKILL.md` binds no run record, and `aletha verify lint` still passes
  all three with every feature verified.
- Added to Scope: the feature map `verify-drive.md`, whose `covers` include
  `fixtures/verify-skill/**` (updated and driven again), and
  `docs/architecture/reference-fixtures.md`, which said generated skills are never edited.

## Untested until merge

none
