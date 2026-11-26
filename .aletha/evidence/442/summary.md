## Summary

The ticket bundled two small changes to the contract of a generated `verify-<app>` skill. The contract table in `docs/architecture/verify-skill.md` now names the 64-character limit on `name` and points to `packages/core/src/skill.ts` as the one definition shared with `aletha skills lint`. `aletha verify lint` now refuses any module file (`.js`, `.mjs`, `.cjs`, `.ts`, `.mts`, `.cts`) that is neither `app.mjs` nor a driver, so a helper module can no longer change what a recorded run executed without making the run record stale. The run record keeps its shape: no committed record changes and nothing was re-recorded.

## Changes

- `verify lint` (and so `verify doctor` and `verify drive`) reports `<file>: a module that is neither app.mjs nor a driver: no run record binds it, …; move it into app.mjs or a driver` for such a file anywhere in the skill folder, including a dotfile module in `drivers/`; a module under a protected folder such as `scripts/` is reported once, as that folder.
- The contract table's `SKILL.md` row names the 64-character `name` limit and `packages/core/src/skill.ts` (`skillFrontmatterRules`); a new row states the module rule.
- The run-record section of `docs/architecture/verify-skill.md` records the decision (refuse instead of binding imported modules) with its reasons and what stays outside the record.
- The `verify-lint` driver gained a case for the new rule; the `verify-lint` and `verify-drive` maps describe it, and both features were driven again.

## After merge

none

## Risks and deviations

- Decision on item 2 (written into the ticket before `start`): refuse, not a wider record. The three cold-generated skills under `fixtures/verify-generated/**` import only `node:` builtins and keep helpers in `app.mjs` and the drivers, as the generator template says, so they pass `verify lint --require-verified` unchanged (P5). Binding imported modules would need an import parse that cannot follow dynamic imports, would bind repo code for imports leaving the skill, and would change the record shape so every committed record became invalid.
- Still outside the record and left to the reviewer: `node:` and package imports, imports that leave the skill folder, one driver importing another driver (each feature's record holds only its own driver), and code loaded from a skill file without one of the six extensions (an extensionless file imported by path, a JSON module, any file through `createRequire`; found by the reviewer, now stated in the contract). Refusing these needs an import parse; not done here.
- Added criteria P5 (the generated skills) and P6 (the two new tests by name) and the `verify-drive` map to Scope before `start`; the ticket's static-gate criterion moved from P5 to P7.

## Untested until merge

- The new tests and the `verify-lint` and `verify-drive` drives ran on macOS only; the Linux runner (`gate-exec`) has not run them, as no CI runs until 2026-12-01.
