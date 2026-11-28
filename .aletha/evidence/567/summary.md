## Summary

The product's frontmatter reader (behind `aletha map lint`, `aletha verify lint` and `aletha skills lint`) kept the quotes of a quoted value followed by a comment, so `name: "qname" # a comment` was read as `"qname"` and the skill was refused. It now reads a whole quoted value first and allows a ` # comment` after it; a `#` inside quotes stays text. Text after the closing quote that is no comment, a missing closing quote, and an escape JSON does not know are now refused at their line, in the same words as Stage 0's `gate:skills`. Every feature map, verify skill and `SKILL.md` in the repository lints exactly as before.

## Changes

- `packages/core/src/feature-map-scalar.ts` (split out of `feature-map.ts`, which would pass the ratchet's 400-line limit): `parseScalar` matches a whole single-quoted (`''` for a quote) or double-quoted (the escapes JSON knows) value, optionally followed by whitespace and a `#` comment; plain values are unchanged.
- A quoted value with other text after its closing quote, without a closing quote, or with an escape or raw control character JSON does not know is a finding at its line (top-level values, list items, nested map values; for flow list items the key's line, once per message), in Stage 0's words; before, the first was read as plain text and the escape as the raw text between the quotes.
- A ` # comment` after a quoted item inside a flow list (`covers: ["a" # c]`) is refused at the key's line, with a message that the comment hides the list's closing bracket, since in YAML it would comment out the closing `]`.
- Table tests in `packages/core/src/feature-map.test.ts` cover both directions: double and single quotes before a comment, `#` inside quotes (also in a flow list), an escaped quote, a doubled single quote, plain values with comments, and each refusal with its line.
- New shared skill cases `valid/quoted-comment`, `invalid/frontmatter--after-quote` and `invalid/frontmatter--escape` under `fixtures/skills/cases/`, run through both readers with the same expected text; the cases README says how Prettier rewrites frontmatter quotes.
- The feature maps `map-lint`, `map-drift`, `verify-lint` and `skills-lint` describe the quoted values; all four features were driven again.

## After merge

- A promote is due: the vendored bundle `tools/vendor/aletha.mjs` gets this fix only with the next promote, which this PR does not do: run `pnpm promote`, then commit `tools/vendor/aletha.mjs` in a promote PR (`pnpm promote --check` shows whether the bundle lags). Until then the gate's product rows still read a quoted value followed by a comment with its quotes.

## Risks and deviations

- Refusing an escape JSON does not know (for example `"C:\work"`) is new in the product; no file in the repository has one (P5 shows identical output for every feature map, verify skill and skills directory).
- On a refused quoted value the reader keeps the text as written, so the rules may add their own findings: `name: "a" b` also reports that the name is not kebab-case and not the folder name (P2). Stage 0 stops at the first error and prints only the parser's line; the `skills-lint` map says so. The shared invalid cases put the bad value on `description`, where no rule adds a finding.
- P5 compares the branch's reader with the vendored bundle, which on `main` at `c71c6f2` printed exactly what `main`'s source printed (checked by hand before the change); after the next promote P5 compares the fixed reader with itself.
- `map drift` reads `covers` through the same parser and, as before, leaves the parser's findings to `map lint`: a glob with text after its closing quote is kept as written there.
- A comment after a plain flow list item (`covers: [a # c, b]`) is still read as before (`a`, `b`), without a finding, although in YAML it would hide the closing `]`: the ticket keeps plain values and their comments unchanged (review nit, not changed here).
- Scope: `packages/cli/src/skills/**` was dropped before `start` (the cases test picks up new cases without an edit); the four feature maps are listed by name; `packages/core/src/feature-map-scalar.ts` was added after `start` for the split.

## Untested until merge

- P1 to P6 have not run on the Linux runner; Actions starts no jobs until 2026-12-01.
