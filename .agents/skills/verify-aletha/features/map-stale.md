---
covers:
  - "packages/core/src/map-stale*"
  - "packages/cli/src/map/stale*"
last_verified: 2026-12-22
status: verified
---

# map stale

## Sub-features

- `aletha map stale [--ref <ref>] [--root <dir>] [--format text|json]` lists the feature maps in the
  tree of `--ref` (default `main`) with `status: verified` whose covered files changed on its
  first-parent history after the map was last verified. Rules: `docs/architecture/verify-skill.md`,
  "Stale maps".
- Last verified means the later of two commits: the one that last moved the map's `last_verified`
  forward and the one that last wrote its run record `features/<id>.run.json`. The commit counts, not the
  date, so a change later on the same day makes the map stale; another edit of the map does not
  verify it, nor does a date that is lost and comes back or moves back. A renamed map counts as
  verified by its rename.
- Per stale map: the number of covered files, commits and days, the verifying commit, then each
  commit and each file, a deleted one included. Most changed files first, then by name. The map and
  its own record never count, also when `covers` match them.
- A verified map whose `covers` match no file at the ref is listed as `its code is gone`; a `draft`
  or `stale` map as `not judged`.
- `--format json` prints the same as one document: `schema` 1, `at`, `stale`, `gone`, `unverified`,
  `fresh`.
- Exit 0 whatever it finds. Exit 1 with nothing on stdout: an invalid map (each finding of
  `map lint` named), an unknown ref, a shallow or partial clone, a directory outside git, a `--root`
  that is no directory.
- Reads git objects only, never the working directory; offline.

## How to get to it (user POV)

On an up-to-date full clone run `aletha map stale`, drive each feature it names again, correct its
map and set `last_verified` (or record the run). `map drift` asks the same question of one branch
before it merges. During development the command is `node packages/cli/src/bin.ts map stale`.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs map-stale`. In a copy of
`fixtures/feature-map/repo/` it commits, at fixed dates: a covered change before the verifying commit
and an uncovered one after it (0 stale); a covered change two hours after it and one three days on
(both named with the file, text and JSON); a new `last_verified` (0 stale; `--ref` with the commit
before still stale); a draft beside a map whose covers match nothing; then it asserts the refusal of
an unknown ref and of an invalid map.

## Gotchas

- A map driven again on the day it already names, without a run record, changes nothing the command
  can see: it stays stale until `last_verified` or the record changes. `verify drive --record`
  avoids that.
- "Days" run from the verifying commit to the judged commit, not to today, so the same commit always
  gives the same output.
- First-parent history: a merged branch counts as its merge, a direct commit as itself.
- In local mode the maps are not in git, so the command finds none.
