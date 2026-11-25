## Summary

V-1 (#14) splits the repo interview into a skill the user's harness runs and CLI checks of its output. This PR adds the first check, `trellis verify lint <skill-dir>`, and fixes the contract every later V-1 ticket builds on: what a generated `verify-<app>` skill folder must hold. The command reads the folder, runs none of its code, and prints one line per problem with the file, the rule and the fix, or one ok line.

## Changes

- New command `trellis verify lint <skill-dir>`: checks `SKILL.md` (name equal to the folder, a description with `Use when`, the six sections Launch to Helpers in order, no placeholders), `app.mjs`, `features/README.md`, every feature map with the rules of `trellis map lint`, one driver per map and nothing else in `drivers/`.
- It refuses a `features/README.md` that lists the features (a table line or a line naming a map file): the folder is the list (#351).
- It refuses the names this repo protects wherever they are (`scripts/`, `AGENTS.md`, `CLAUDE.md`, lockfiles and pnpm config, `tsconfig*.json`, `eslint.config.*`, `.gitattributes`, `CODEOWNERS`) and `package.json`, at any depth and in any case, and symlinks that point out of the skill folder; it never follows a symlink.
- A path that is not a skill folder is refused with one line, `verify lint: cannot read <dir>: <reason>`.
- The rules live in `packages/core/src/verify-skill.ts` as pure functions with a zod schema for the `SKILL.md` frontmatter; the section and placeholder code is shared with the feature-map lint (`lintMarkdownContract`). The shared frontmatter reader now also accepts `>` and `|` block scalars and one level of nested maps (such as a skill's `metadata`), so `map lint` accepts those too; its messages are unchanged.
- New fixture skill `fixtures/verify-skill/verify-ok/`, the `verify-lint` driver and feature map of `verify-trellis` (re-driven `map-lint` and `map-drift` too), and `docs/architecture/verify-skill.md` with rows in the repo contracts and the module map.

## After merge

none

## Risks and deviations

- The ticket's Scope gained the `map-lint` and `map-drift` feature maps before `start` (both cover `packages/core/src/feature-map.ts`, which this change refactors) and `.trellis/baseline.json` after it: the refactor removed two counted ratchet violations in `feature-map.ts`, so the baseline went down. #380 also edits the baseline; whichever merges second resolves a small conflict there.
- Dotfiles in `drivers/` (such as `.DS_Store`) are allowed, as `drive.mjs` skips them; the ticket says nothing else may be there.
- This repo's own `verify-trellis` skill does not pass `verify lint` (no `app.mjs`, a runner under `scripts/`, placeholders in indented code); that is expected and written in its feature map.
- The `repo-contracts.md` table was realigned by Prettier because the new owner name is one character wider than the column.

## Untested until merge

- The proofs and the tests ran on macOS only; the Linux runner of `gate-exec` has not run them (no Actions minutes until 2026-12-01). The tests create real symlinks in a temp folder, which Linux supports the same way.
