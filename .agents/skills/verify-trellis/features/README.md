# Trellis feature map

The feature map describes what the `trellis` CLI does from a user's point of view, which source
files implement each feature, and how to drive it with the `verify-trellis` skill. One file per
feature; the file name (without `.md`) is the feature id, the name of its driver
`../drivers/<id>.mjs` and the `scripts/drive.mjs` subcommand that runs it. `drive.mjs doctor`
reports a map without a driver and a driver without a map.

This folder is the list of features: every `*.md` file here except `README.md` is one feature map.
No file lists them by hand. To see them with their status:

    grep -H '^status:' .agents/skills/verify-trellis/features/*.md

Each map's `How to get to it (user POV)` names the command a user types;
`node .agents/skills/verify-trellis/scripts/drive.mjs list` prints the ids that have a driver.

## File format

Frontmatter:

- `covers`: non-empty list of repo-relative globs of the source files that implement the feature.
  A change to a covered file means the feature must be driven again and its map file updated.
- `last_verified`: ISO date (`YYYY-MM-DD`) of the last successful drive.
- `status`: `verified` (driven end to end on `last_verified`), `draft` (not yet driven), or
  `stale` (covered files changed since).

Body: exactly these H2 sections, in this order, none empty:

1. `Sub-features`: the behaviors the feature has, one bullet each.
2. `How to get to it (user POV)`: the command a user types and what they see.
3. `Driving it with the CLI harness`: the `drive.mjs` command, the fixtures it uses, and what it
   asserts.
4. `Gotchas`: what surprised the last person who drove it.

No placeholders: no `TODO`, no `TBD`, no angle-bracket markers, no empty sections.

## Adding a feature

A new feature adds its own files and edits no shared line: the map `features/<id>.md` in this
folder, the driver `../drivers/<id>.mjs` (contract in `../SKILL.md`, "Drive") and its fixture under
`fixtures/`. Renaming a feature renames its map and its driver.
