## Summary

The `skills` row swap #599 found one case where the built-in `aletha/skills` is green and Stage 0's check is red: `description: # Use when asked.` The product's frontmatter reader kept the value as the text `# Use when asked.`, which holds "Use when". In YAML, and in Stage 0's reader, a value that is only a comment is empty. Now `skills lint`, `map lint` and `verify lint` read it as empty, so such a description is refused as missing.

## Changes

- `key: # …` reads as `key:`: empty, and the lines below it are the key's block.
- A nested value or list item that is only a comment reads as empty text.
- A plain item with a ` # comment` inside a flow list (`[a, # c]`) is refused with the message quoted items already get, instead of being read silently.
- New shared case `fixtures/skills/cases/invalid/description--comment-only`; Stage 0 refuses it with the same line, so it needs no `stage0.txt`.
- The feature maps `skills-lint`, `map-lint` and `verify-lint` say so, and `map-drift`, which `gate:map-drift` asked for because it covers the parser files too; all four driven green.
- `.aletha/corrections.jsonl` records the owner's request for a copyable approve-and-merge command (class `owner-action-without-command`; #605 makes `ship` print it).

## After merge

none

## Risks and deviations

A feature map or skill that relied on `key: # text` being read as text now reads it as empty, and a flow list with a plain ` # comment` inside it (`[a, # c]`, `[a # c, b]`) is now refused at its line, as a quoted item before a comment already was: in YAML the comment hides the closing `]`. No frontmatter in this repository has either form. The vendored bundle `tools/vendor/aletha.mjs`, which the gate runs, gets this only through the promote #607.

## Untested until merge

none
