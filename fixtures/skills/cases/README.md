# Skill folder cases

Cases of the product's `aletha skills lint` (`packages/cli/src/skills/`), which the gate row
`skills` runs as the built-in `aletha/skills` since #599: `packages/cli/src/skills/skills-cases.test.ts`
runs every case, so a case added here is run without an edit. Until #599 the test ran each case
through Stage 0's check (`tools/gate/checks/skills.mjs`, now gone) too, and a `stage0.txt` pinned
where Stage 0 differed; those files went with it (see "Former Stage 0 cases" below).

- A case is one skills directory: one or more skill folders, each with its `SKILL.md` (or without
  one, for `skill-md--missing`), files next to them (no skill; the linter skips them) and the
  expected output. Output paths are relative to the case.
- `valid/<name>/`: the product accepts every folder.
- `invalid/<rule>--<defect>/`: the product refuses it with exactly the lines of `expected.txt`.
  `<rule>` names the rule the case breaks: `skill-md`, `frontmatter`, `name`, `description` or
  `body`.

An unclosed frontmatter is built by the test itself: Prettier rewrites a lone opening `---` line as
`***`, so it cannot live here as a file. Prettier also rewrites a frontmatter value's quotes to the
style that needs fewer escapes: a case keeps a double-quoted value only with an escape single
quotes cannot write (`\t` in `valid/quoted-comment`), and a single-quoted one only when it holds
more double quotes than single ones.

## Former Stage 0 cases

Where Stage 0's reader differed from the product on a case here, the product's side stays: the
block scalars `valid/description-folded` and `valid/description-literal`, which Stage 0 refused
as a `description`; `invalid/frontmatter--indicator-nested`, whose indented lines Stage 0 skipped
and accepted; and the wording of `invalid/frontmatter--duplicate-key`, `--missing`,
`--broken-yaml` and `--indicator`. Outside these cases the two also differed on a `- item` line
without indent under an empty key (the product reads it, Stage 0 refused it) and on a key that
starts with a digit (the product refuses it, Stage 0 read it) (`summary.md` of #599).

The rejecting cases of Stage 0's own test (`tools/gate/checks/skills.test.mjs`, gone in #599) live
here and in `packages/core/src/skill.test.ts` and `feature-map.test.ts`:

- a name other than the folder's, not kebab-case, or over 64 characters: `name--folder`,
  `name--pattern`, `name--length`;
- a description without "Use when" or over 1024 characters: `description--use-when`,
  `description--length`;
- no frontmatter, a body over 500 lines: `frontmatter--missing`, `body--length`;
- a duplicate key: `frontmatter--duplicate-key`;
- an indented line below a one-line value: `frontmatter--indented-line`;
- a value starting with an indicator: `frontmatter--indicator`, and `feature-map.test.ts`;
- text after a closing quote: `frontmatter--after-quote`; an unknown escape:
  `frontmatter--escape`; an unclosed quote and a raw tab in double quotes: `feature-map.test.ts`;
- a key without a space after its colon: `frontmatter--key-without-space`.
