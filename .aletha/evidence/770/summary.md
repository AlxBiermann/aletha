## Summary

#766 taught the generator template to name the pair `aletha evidence run P1 …`, then
`aletha evidence artifacts P1`, but the verify skills committed as fixtures still named only
`aletha evidence run`, so an agent copying them learned the old flow. Their Evidence sections now
name both commands with the template's words, and the `verify-lint` drive checks the line numbers
of `verify-ok/SKILL.md` where they moved to.

## Changes

- `fixtures/verify-skill/verify-ok/SKILL.md` and the `vite-react` and `electron` skills under
  `fixtures/verify-generated/` capture a drive with the template's sentence: "Capture a drive as a
  proof, then register the files it wrote (each with a fixed `--name`): `aletha evidence run P1 …`,
  then `aletha evidence artifacts P1`."
- The `next` skill, which says its repository has no `.aletha/policy.json`, now says neither
  `aletha evidence run` nor `aletha evidence artifacts` is used there.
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
