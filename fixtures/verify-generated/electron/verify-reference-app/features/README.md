# Feature map

One file per feature: what a user does with it, which files implement it, and how the skill drives
it. The file name without `.md` is the feature id and the name of its driver `../drivers/<id>.mjs`.
This folder is the list of features; no file lists them by hand. `aletha verify list` prints them
with their status.

## File format

Frontmatter:

- `covers`: non-empty list of repo-relative globs of the files that implement the feature.
- `last_verified`: ISO date (`YYYY-MM-DD`) of the last passing drive.
- `status`: `verified`, `draft` or `stale`. A new map starts as `draft`. Only `aletha verify drive <id> --record` sets `verified`, after a pass, together with the run record `<id>.run.json` beside the map; `aletha verify lint` refuses `verified` without a record of the current files.

Body: exactly these H2 sections, in this order, none empty:

1. `Sub-features`: the behaviors the feature has, one bullet each.
2. `How to get to it (user POV)`: where a user finds it and what they see.
3. `Driving it with aletha verify`: what the driver does and what it asserts.
4. `Gotchas`: what surprised the last person who drove it.

No placeholders outside code: no `TODO`, no `TBD`, no marker in angle brackets, no empty sections.
The lint skips inline code and code blocks: keep a marker there only where it stands for any value
(`<id>` in a file name), never where this app has one.

## Adding a feature

Add the map `features/<id>.md` and its driver `drivers/<id>.mjs`; there is no shared line to edit.
