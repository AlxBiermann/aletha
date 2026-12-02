# Skill folder cases

Shared by Stage 0's `gate:skills` (`check` in `tools/gate/checks/skills.mjs`) and the product's
`aletha skills lint` (`packages/cli/src/skills/`): `packages/cli/src/skills/skills-cases.test.ts`
runs every case through both, so a case added here is run by both without an edit.

- A case is one skills directory: one or more skill folders, each with its `SKILL.md` (or without
  one, for `skill-md--missing`), files next to them (no skill; both linters skip them) and the
  expected output. Output paths are relative to the case.
- `valid/<name>/`: the product accepts every folder.
- `invalid/<rule>--<defect>/`: the product refuses it with exactly the lines of `expected.txt`.
  `<rule>` names the rule the case breaks: `skill-md`, `frontmatter`, `name`, `description` or
  `body`.
- Stage 0 prints the same lines as the product (accepts a valid case, prints `expected.txt` for an
  invalid one), unless the case has a `stage0.txt`: then Stage 0 prints exactly that (an empty file:
  Stage 0 accepts the case). Every case with a `stage0.txt` is listed below, and only those.

An unclosed frontmatter is built by the test itself: Prettier rewrites a lone opening `---` line as
`***`, so it cannot live here as a file. Prettier also rewrites a frontmatter value's quotes to the
style that needs fewer escapes: a case keeps a double-quoted value only with an escape single
quotes cannot write (`\t` in `valid/quoted-comment`), and a single-quoted one only when it holds
more double quotes than single ones.

## Differences

Cases where Stage 0 and the product disagree today, with the side that is right. The product reads
the frontmatter with the parser `aletha map lint` and `aletha verify lint` use (a YAML subset);
Stage 0 has its own line reader. Both refuse the same YAML indicator forms at a value's start
(#594); among the cases here what is left is wording, the block scalars Stage 0 refuses as a
`description`, and indented lines Stage 0 does not read. The
differences end with the remaining step of #593 (formerly #398): after a promote of the bundle,
the `skills` row runs the product and Stage 0's reader and these `stage0.txt` files go.

- `valid/description-folded` right in the product: a folded (`>`) block scalar is a valid YAML
  string; the product reads the folded text and checks its length and "Use when" on it. Stage 0
  reads the `>` header and skips the indented text, then refuses the `description` as not a
  single-line value and without "Use when" (#398).
- `valid/description-literal` right in the product: a literal (`|`) block scalar is a valid YAML
  string too; its line breaks stay in the text, whose length and "Use when" the product checks.
  Stage 0 refuses it as above (#398).
- `invalid/frontmatter--duplicate-key` wording only: both refuse line 4; Stage 0 also names the
  line of the first `description` (#559).
- `invalid/frontmatter--missing` wording only: both refuse; the product prints the shared parser's
  message with its line (#398).
- `invalid/frontmatter--broken-yaml` wording only: both refuse line 3; the product prints the
  shared parser's message (#398).
- `invalid/frontmatter--indicator` wording only: both refuse each value that starts with a YAML
  indicator at its line; Stage 0 names its own subset after the semicolon, the product says to
  quote the value (#594).
- `invalid/frontmatter--indicator-nested` right in the product: the product's reader reads the
  nested value and the list item, and refuses each as it starts with an indicator; Stage 0 skips
  the indented lines below an empty key and accepts the case (#594).
