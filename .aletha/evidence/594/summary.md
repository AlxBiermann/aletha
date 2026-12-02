## Summary

Asked: `aletha skills lint` must refuse a frontmatter value that starts with a YAML indicator (`license: [a, b]`, `description: &d …`), as Stage 0's skills check does, so the gate row `skills` can move to the product. Now the reader shared by `skills lint`, `map lint` and `verify lint` refuses the same indicator forms as Stage 0, at the value's line. Feature maps keep their flow lists (`covers: [a, b]`); only `skills lint` turns them off, so `[a, b]` in a `SKILL.md` is refused as Stage 0 does. Every map, `SKILL.md` and generated skill on `main` lints exactly as before.

## Changes

- A plain value, list item, nested value or flow item that starts with `]`, `{`, `}`, `,`, `&`, `*`, `!`, `%`, `@`, a backtick, `|` or `>` (other than a block-scalar header), or `-`, `?`, `:` before a space or the end, is a finding at its line: `` `license`: a value starting with "&"; quote it: this reader takes no YAML syntax that starts with "&" ``.
- `readFrontmatter` takes `{ flowLists: false }`; `skills lint` passes it, so `[a, b]` in a `SKILL.md` is refused with `[`. `map lint` and `verify lint` still read flow lists; a verify skill's own `SKILL.md` under `.agents/skills/` is judged by `skills lint` like every other, which is what Stage 0's check covered.
- New shared cases `invalid/frontmatter--indicator` (one skill folder per indicator form) and `invalid/frontmatter--indicator-nested` run through both readers; the cases README lists them and its stale sentence about block scalars is corrected.
- The feature maps `map-lint`, `map-drift`, `verify-lint` and `skills-lint` describe the rule and were driven again.

## After merge

- Promote the bundle so the gate uses the new reader: `pnpm promote`, in a PR you merge.
- Then the remaining step of #593: the `skills` row of `.aletha/gate.json` becomes `{ "id": "skills", "use": "aletha/skills", "fix": "correct the SKILL.md frontmatter" }`, and Stage 0's `tools/gate/checks/skills.mjs`, its test and the cases' `stage0.txt` files go.

## Risks and deviations

- Scope grew before `start` (orchestrator's decision): `packages/core/src/feature-map.ts`, `skill.ts` and `skill.test.ts`, because the ticket's P1 needs `[a, b]` refused in a `SKILL.md` while `map lint` keeps flow lists.
- Indented lines differ on purpose: the product reads nested values and list items and refuses an indicator there; Stage 0 skips indented lines below an empty key and accepts them (`invalid/frontmatter--indicator-nested`, listed in the README).
- The message after the semicolon is the product's own; Stage 0 names its subset there instead (`stage0.txt` of the case).
- The comments in `skill.ts` and `feature-map-scalar.ts` that name `tools/gate/checks/skills.mjs` stay; they are true until the row swap.
- Two differences between the readers older than this ticket remain (found in review, reproduced, outside Scope): a `- item` line without indent under an empty key passes `skills lint` but Stage 0 refuses it, and a key starting with a digit (`1key: x`) passes Stage 0 but `skills lint` refuses it. After the `skills` row swap the first would pass the gate; worth deciding before that swap.

## Untested until merge

- The proofs on CI's Linux runner (`gate-exec`); they ran on macOS here.
