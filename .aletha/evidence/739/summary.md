## Summary

The ticket asked for the model of `.aletha/installed.json`, the record of what `aletha init` and `aletha update` wrote from a template, and the rule that tells an untouched file from a locally changed one (#581). Core now reads, checks and writes that record and classifies a file; nothing writes the file yet, so nothing changes for a user of the repo until #743 wires it into `init`.

## Changes

- `readInstalled` reads the file's text in any formatting and refuses a text over 1048576 characters, one that is not JSON, and a key an object holds twice, naming its place; then `parseInstalled` checks the value.
- `parseInstalled` refuses with one `<key>: <message>` line per problem, naming paths as `files["AGENTS.md"].written`: another version, a hash not `sha256:` plus 64 lower-case hex digits, a path that is absolute, empty, `__proto__`, holds a `.`, `..`, `.git` or empty segment, a backslash or a control character, an unknown or repeated harness, a `cli` or `repo` that `init` would refuse as an option, and each unknown key.
- `aletha init`'s `--cli` and `--repo` rules moved into core (`isCliLine`, `isRepoName`); `init` refuses the same values with the same text as before, and the manifest's `inputs` pass the same rules.
- `renderInstalled` writes two-space JSON with a final newline, paths sorted and harnesses in a fixed order, so equal manifests are equal bytes.
- `fileState` gives `current`, `deleted locally`, `will be created`, `will be replaced` or `changed locally`, with `behind` for `update --check`: a file deleted after Aletha wrote it is not behind; a changed file is behind until its entry records the new rendering as shown.
- `docs/architecture/init-installed.md` documents the format, the reader and the rule for #743, #744 and #745, linked from `docs/architecture/init.md` and `docs/architecture.md`.

## After merge

none

## Risks and deviations

- Six files were added to the ticket's Scope after `start`: the three doc files, since the follow-up tickets need the format written down and the ticket named no doc; `packages/cli/src/init/setup/inputs.ts`, which the review asked to share its `--cli` and `--repo` rules with the manifest; and the `init` feature map, whose refusal line now names those rules (driven again: `drive init: ok`); and `packages/cli/src/init/setup/refusals.test.ts`, for two `init` refusal cases.
- Beyond the ticket's list, the review asked for more refusals: a path with an empty segment, a backslash, a control character, a `.git` segment or the name `__proto__`, a harness named twice, duplicate keys in the text, and `cli`/`repo` values `init` refuses.
- `aletha init` is stricter than before: `--cli` is refused with any C0 or C1 control character (TAB, ESC, NEL among them), and `--repo` with a `.` or `..` owner or name; the refusal text is unchanged.
- A refused path key hides the problems of its entry: zod checks an entry only when its key passed.

## Untested until merge

none
