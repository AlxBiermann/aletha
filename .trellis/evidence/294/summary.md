## Summary

The ticket asked to stop the merge conflicts in `.agents/skills/verify-trellis/features/README.md`: every PR that added a feature map appended a row to one hand-kept table there, and on 2026-11-23 that table alone caused at least six conflicts resolved by hand. The table is gone; the folder of map files is the list. The README now says how to list the maps from their own front matter and that a new feature adds only its own files.

## Changes

- `features/README.md`: the `## Features` table (24 rows) is removed; the intro says every `*.md` file in the folder except `README.md` is one feature map and names `grep -H '^status:' .agents/skills/verify-trellis/features/*.md` (maps with their status) and `drive.mjs list` (ids with a driver).
- `features/README.md`: a new section "Adding a feature" says a feature adds its map, its driver and its fixture, and edits no shared line; the file format section is unchanged, so the `feature-map` check's fix message still points at the right text.

## After merge

none

## Risks and deviations

- `.agents/skills/verify-trellis/SKILL.md` still says the features are listed in `features/README.md` and asks for "its row there". It is protected and changes in #297; until then an agent following it finds no table and the README tells it what to do instead.
- Adding a feature still touches shared files outside this folder: `docs/architecture.md` when the ticket documents its module (#291) and `packages/cli/src/program.ts` (one import and one registration line) for a new CLI command.

## Untested until merge

none
