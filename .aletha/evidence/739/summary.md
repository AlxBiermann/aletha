## Summary

The ticket asked for the model of `.aletha/installed.json`, the record of what `aletha init` and `aletha update` wrote from a template, and the rule that tells an untouched file from a locally changed one (#581). Core now reads, checks and writes that record and classifies a file; nothing writes the file yet, so nothing changes for a user of the repo until #743 wires it into `init`.

## Changes

- `parseInstalled` reads a version 1 manifest (`inputs` with `cli`, `harnesses`, `repo`; per path the hashes `written` and `rendered`) and refuses it with one `<key>: <message>` line per problem, naming paths as `files["AGENTS.md"].written`: another version, a hash not `sha256:` plus 64 lower-case hex digits, an absolute, empty or `.`/`..` path, an unknown or repeated harness, a blank or multi-line `cli`, a `repo` not `<owner>/<repo>`, and each unknown key.
- `renderInstalled` writes two-space JSON with a final newline, paths sorted and harnesses in a fixed order, so equal manifests are equal bytes.
- `fileState` gives `current`, `deleted locally`, `will be created`, `will be replaced` or `changed locally`, with `behind` for `update --check`: a file deleted after Aletha wrote it is not behind; a changed file is behind until its entry records the new rendering as shown.
- `docs/architecture/init-installed.md` documents the format and the rule for #743, #744 and #745, linked from `docs/architecture/init.md` and `docs/architecture.md`.

## After merge

none

## Risks and deviations

- The three doc files were added to the ticket's Scope after `start`: the follow-up tickets need the format written down, and the ticket named no doc.
- Beyond the ticket's list, a path with an empty segment (`a//b`, a trailing `/`) and a harness named twice are refused too, so a path key and the harness list each have one spelling.
- A refused path key hides the problems of its entry: zod checks an entry only when its key passed.

## Untested until merge

none
