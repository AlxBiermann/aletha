---
covers:
  - "packages/core/src/feature-map*"
  - "packages/cli/src/map/**"
last_verified: 2026-12-22
status: verified
---

# map drift

## Sub-features

- Compares `git diff --name-only --no-renames base...HEAD` (changes since the merge base) of the git
  repository that contains the working directory, also when run from a subdirectory.
- Reads `covers` from every `.agents/skills/verify-*/features/*.md` except `README.md`, through the
  same frontmatter parser as `map lint`; only `covers` has to be valid. A quoted glob may be
  followed by a ` # comment` (#567), and `covers: # …` is an empty value like `covers:`, whose
  list below it is read (#606); the parser's findings (a glob with other text after its closing
  quote, one starting with a YAML indicator such as `*` (#594), or a ` # comment` inside a flow
  list (#606), among them, kept as written) are `map lint`'s to report, not `map drift`'s.
  A valid double-quoted glob is matched after decoding its JSON escapes.
- A map file drifts when a changed path matches one of its `covers` globs (`path.matchesGlob`) and
  the map file itself is not among the changed paths.
- Per drifting map: the map file, each changed path that triggered it, and the fix hint "update the
  map, drive the feature again, set `last_verified`"; then a count and exit 1. Without drift it
  prints `map drift ok` with the map and changed-file counts and exits 0.
- Missing `--base`, an unknown base ref, a directory outside git, or unreadable `covers`: exit 1
  with the reason (git's own message, or the lint finding of `covers`).
- Local mode (#924): in a work tree whose state root is its local folder
  (`docs/architecture/local-mode.md`) it is refused before git diffs anything, exit 1, with one
  line that starts `map drift: not part of local mode: the feature maps are in the local folder`,
  names that folder's absolute path, says that a diff cannot show whether maps outside git
  changed with the code, and ends `local mode has no drift check`. A relative `ALETHA_HOME` is
  refused with its line. A gate row `aletha/map-drift` in a local gate config is therefore red
  with that line. Tests: `packages/cli/src/map/local.test.ts`.

## How to get to it (user POV)

Before opening a PR, run `aletha map drift --base origin/main` from anywhere in the repo. During
development the command is `node packages/cli/src/bin.ts map drift --base origin/main`. A user sees
`map drift ok`, or the maps to update with the paths that made them stale.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs map-drift`. It copies
`fixtures/feature-map/repo/` (map `greet.md` covering `src/greet/**`, plus the uncovered
`src/other.js`) three times, makes each copy a git repo with a base commit on `main` and a branch
`feature`, and commits one change per copy. It asserts exit 1 naming `greet.md` and
`src/greet/index.js` when the covered file changed without the map, and exit 0 when the map changed
too or when only `src/other.js` changed.

## Gotchas

- It judges one branch against its base. Which maps on the main line fell behind over time is
  `aletha map stale` (feature `map-stale`).
- Only committed changes count (`base...HEAD`); commit before you run it, or it reports
  `0 changed file(s)`.
- `map drift` and `map lint` cover the same files, so a change to either command drifts both maps:
  drive both and touch both map files. `verify-lint` covers `packages/core/src/feature-map*` too,
  and `skills-lint` reads its frontmatter parser (`readFrontmatter`) through `skill.ts`.
- The comparison itself is `packages/core/src/feature-map-drift.ts`; it reads no state machine
  block, so a map whose block is malformed still drifts or passes by its `covers`.
- Globs follow `path.matchesGlob`: `*` does not match a leading dot, so `src/*` misses `src/.env`.
- The drive and its tests strip inherited `GIT_*` variables; a git hook sets `GIT_DIR`, which would
  point the temp repo's git commands at this repo.
