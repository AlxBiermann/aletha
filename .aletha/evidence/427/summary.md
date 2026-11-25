## Summary

`trellis verify lint` now checks a `verify-<app>` skill's `name` and `description` with the same rules and the same words as `trellis skills lint` (Stage 0's `gate:skills` wording), so one defect reads the same in both commands. Its messages for those two keys change, and it now also refuses a `name` over 64 characters; it still reports them at the key's line, first within that line, and keeps its own `verify-` prefix rule. The frontmatter parser of `feature-map.ts` is now exported as `readFrontmatter`, and `skills lint` reads through it directly.

## Changes

- `verify lint` prints `` `name` "verify-ok" must equal the folder name "verify-renamed" `` and `` `description` must say when to use the skill ("Use when …") `` (and the other `name`/`description` messages of `skills lint`) instead of its own zod messages.
- The `verify-` prefix rule stays in `verify lint`, worded like the other rules: `` `name` "web" must match ^verify-[a-z0-9]+(-[a-z0-9]+)*$: verify- and the app name ``; it fires only for a kebab-case name, since `skills lint`'s kebab-case rule covers the rest, and comes before the folder rule, as before.
- New: `verify lint` refuses a `name` longer than 64 characters (`` `name` has 65 characters, at most 64 allowed ``), as `skills lint` does.
- `packages/core/src/skill.ts` exports `skillFrontmatterRules` (the `name` and `description` rules keyed by frontmatter key) and reads the frontmatter with `readFrontmatter` instead of `lintMarkdownContract` with an open schema and a placeholder filter.
- `packages/core/src/feature-map.ts` exports `readFrontmatter` (keys, key lines, parser findings, first body line); nothing it already did changes.
- The `verify-lint` driver expects the two new lines; the maps `verify-lint`, `verify-drive`, `map-lint`, `map-drift` and `skills-lint` say where the rules live, and all five features were driven again.

## After merge

none

## Risks and deviations

- The ticket says `verify-skill.ts` imports the rule constants of `skill.ts`. It imports `skillFrontmatterRules` (and `SKILL_NAME` for the prefix rule) instead, so the messages, not only the limits, have one definition.
- `verifySkillFrontmatterSchema` and the type `VerifySkillFrontmatter` are gone: nothing imported them.
- A missing `name` or `description` in a verify skill now reads `frontmatter needs …` at line 1 (zod's "expected string" message before), and an empty description gives one finding instead of two.
- Within one line, the `name` and `description` rules come first, as zod's messages did. One edge differs: on the line of a duplicate `name` or `description` key, the rule now comes before `duplicate key`; the folder rule now comes before a placeholder on the `name` line (it came last).
- `docs/architecture/verify-skill.md` still describes the `name` rule without the 64-character limit; it is outside this ticket's Scope and is filed as a follow-up.

## Untested until merge

- The proofs and tests ran on macOS only; the Linux runner (`gate-exec`) runs them again only after Actions starts jobs again.
