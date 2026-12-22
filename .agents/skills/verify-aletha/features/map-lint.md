---
covers:
  - "packages/core/src/feature-map*"
  - "packages/cli/src/map/**"
last_verified: 2026-12-22
status: verified
---

# map lint

## Sub-features

- Without an argument, lints every `.agents/skills/verify-*/features/*.md` in the working directory
  except `README.md`; with a directory argument, every `*.md` in it except `README.md`.
- `--root <dir>` (#924): the folder whose `.agents/skills/verify-*/features` are linted and that a
  directory argument is relative to (default: the working directory); with it every printed path
  is joined to `<dir>`, so the local folder's maps are named by absolute path. The gate's
  `aletha/map-lint` passes the local folder as `--root` in local mode. Tests:
  `packages/cli/src/map/local.test.ts`.
- Frontmatter: `covers` is a non-empty list of globs, `last_verified` an ISO date, `status` one of
  `verified`, `draft`, `stale`. An invalid or missing key is reported at its line, prefixed with the
  key (for example `status: Invalid option: …`).
- Body: exactly the four H2 sections of `features/README.md`, in order, none empty. A missing
  section is named (`missing section "## Gotchas"`) at the line where it was expected; unexpected,
  duplicate, and out-of-order sections are reported too.
- State machine (#1096): an `aletha-states` block is checked with the findings of
  `aletha map states` (feature `map-states`); a map without one passes as before.
- Placeholders outside code: `TODO`, `TBD`, and angle-bracket markers, each at its line. Before
  the body they are reported under `frontmatter`; only body headings start sections.
- Prints one `file:line message` line per finding and a count, exits 1 on any finding; prints
  `map lint ok: N file(s)` and exits 0 otherwise. No files found, or an unreadable directory: exit 1.

## How to get to it (user POV)

From the repo root run `aletha map lint`, or `aletha map lint some/dir` for another directory.
During development the command is `node packages/cli/src/bin.ts map lint`. A user sees one
`map lint ok` line, or the findings with file and line to jump to.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs map-lint`. It copies
`fixtures/feature-map/repo/` (a repo with a `verify-demo` skill whose `README.md` holds
placeholders) and the three rejecting fixtures `missing-section/`, `placeholder/`, `bad-status/`
into `aletha-verify-*` temp directories. It asserts exit 0 with `map lint ok: 1 file(s)` for the
repo copy, and exit 1 naming the missing `## Gotchas` section, the line of the `TODO` placeholder,
and the key `status` for the others.

## Gotchas

- `aletha map stale` refuses a map with any of these findings (`readFeatureMapHead`), and the state
  of a commit is linted there, not the working directory.
- Placeholder detection skips inline code and fenced code blocks, so write command syntax such as
  `aletha map lint [dir]` or `<file>` in backticks.
- The frontmatter parser is a subset of YAML: `key: value` scalars, block lists (`- item`), flow
  lists (`[a, b]`), `>` and `|` block scalars, and one level of nested `key: value` maps. Anything
  else is reported as an unsupported frontmatter line. A plain scalar ends before ` #` (a comment),
  and a value that is only a comment (`key: # …`) is empty, so a top-level key reads the block
  below it as `key:` does (#606); a quoted one (`'…'` with `''` for a quote, `"…"` with the
  escapes JSON knows) keeps a `#` inside its quotes and may be followed by a ` # comment` only,
  never inside a flow list (#567), where a plain item with a comment is refused too (#606). Other
  text after the closing quote, a missing closing quote, or an escape JSON does not know is a
  finding at the value's line (a flow list's: the key's line, once), in Stage 0's words: "a quoted
  value must end with its closing quote, or a ` # comment` after it", "a double-quoted value may
  hold no control character and only the escapes JSON knows". A plain value, list item, nested
  value or flow item that starts with a YAML indicator Stage 0 refuses (`[` where no flow list is
  read, `]`, `{`, `}`, `,`, `&`, `*`, `!`, `%`, `@`, `` ` ``, `|` or `>` other than a block-scalar
  header, and `-`, `?`, `:` before a space or the end) is a finding at its line (#594):
  `a value starting with "*"; quote it: …` after the key, for example. Flow lists stay on for maps;
  `readFrontmatter(text, { flowLists: false })` turns them off, which only `skills lint` does.
  The scalar reader lives in `packages/core/src/feature-map-scalar.ts`.
- Status text after the key comes from zod and may change with a zod upgrade; assert on the key.
- The fence rules (`feature-map-fence.ts`) decide what is code for the placeholder check and what is
  a state machine block: a block inside a longer fence is text.
- `map lint` and `map drift` share `packages/cli/src/map/` and `packages/core/src/feature-map.ts`,
  so a change to either drifts both map files: drive both features and update both maps.
- `aletha verify lint` runs the same rules on a verify skill's maps and its `SKILL.md`
  (`lintMarkdownContract` in `feature-map.ts` takes the frontmatter schema and sections), and
  `aletha skills lint` reads a `SKILL.md` frontmatter with the same parser (`readFrontmatter`),
  so a change to `feature-map.ts` drifts `verify-lint` and `skills-lint` too: drive all four.
