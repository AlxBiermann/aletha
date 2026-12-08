## Summary

The ticket asked that the policy `aletha init` writes protect `uv.toml` and `poetry.toml`, the two
files the PR workflow's uv and Poetry install obeys besides the manifest and the lockfile. A
repository set up by `aletha init` now sends a pull request that adds or changes either file, at
any depth, to the code owner. `aletha verify lint` also refuses a generated verify skill that holds
one of these names, as it does for the other Python files on the list.

## Changes

- `INITIAL_PROTECTED_PATHS` gains `**/uv.toml` and `**/poetry.toml` in its Python group.
- `aletha verify lint` reports `uv.toml` and `poetry.toml`, anywhere in the skill and in any case,
  as a protected name with the fix "the skill runs with the repo's own dependencies".
- `docs/architecture/init-policy.md` lists both files and why; "Still exposed" in
  `docs/architecture/gate-workflow.md` no longer names them as an exception;
  `docs/architecture/verify-skill.md` names them.
- The `verify-lint`, `verify-drive` and `gate-workflow` feature maps say so; the `verify-lint`
  drive now also refuses `uv.toml` and `references/poetry.toml`. All three were driven again.

## After merge

none

## Risks and deviations

- Scope grew after `start`, in the open: `packages/core/src/verify-skill.ts` and its test,
  `docs/architecture/verify-skill.md`, the `verify-lint` driver and the `verify-lint`,
  `verify-drive` and `gate-workflow` maps. The verify-lint list (#693, #714) holds every other
  Python file name of the protected list, so it gets these two as well.
- This repository's own `.aletha/policy.json` is unchanged: it has no Python files. A repository
  set up by `aletha init` before this change does not get the new patterns; it adds them to its
  policy by hand.

## Untested until merge

none
