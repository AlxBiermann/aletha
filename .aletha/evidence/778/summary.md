## Summary

The owner's decisions on #675 enter the PRD and the architecture text. The PRD gains two P2 rows,
G-6 (stack packs for Java/Spring, Rust and PHP, GA) and G-7 (presets for Angular, Vue/Nuxt and
SolidJS, Beta), and names the new stacks in "Zielgruppe" and in the Guardrails module row. A new
architecture section, `docs/architecture/stack-packs.md`, says what a stack pack and a framework
preset consist of, where each part lives in the code today and which ticket completes it.

## Changes

- `docs/prd.md`: new rows G-6 and G-7 after G-5; one more sentence under "Zielgruppe"; the
  Guardrails row of "Lösung: Produktaufbau" names the Beta and GA stacks and SARIF. The count
  `15 P0-Anforderungen` is unchanged.
- `docs/architecture/stack-packs.md` (new): the six parts of a stack pack with code citations,
  ast-grep as the engine for Aletha's own rules outside JavaScript, packaging, the parts of a
  framework preset, and the open question of non-JavaScript fixtures.
- `docs/architecture.md`: one index line for the new section, after `ratchet.md`.
- `docs/architecture/module-map.md`: G-6 and G-7 in the Guardrails row, column "Later".

## After merge

none

## Risks and deviations

- The decision on #675 assumed ast-grep's JSON output would need converting to SARIF. The section
  records instead that `ast-grep scan --format sarif` writes SARIF itself, and leaves the check of
  the pinned version's log against `parseSarifResults` to #682.
- The ticket cited `BUILD_TOOLS` at `init-detect.ts:88-114`; on `main` the table is at lines
  114-127 (line 88 starts `BUILD_TOOL_NAMES`). The section cites the real lines.

## Untested until merge

none
