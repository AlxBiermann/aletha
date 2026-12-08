## Summary

The ticket asked that the toolchain version files the PR workflow will read (#707–#711) be protected, since a version file picks the compiler and runtime the gate's checks run on. The policy `aletha init` writes now protects `.java-version`, `.sdkmanrc`, `.tool-versions`, `.python-version`, `.php-version` and `.go-version` at any depth, so a PR that changes one waits for a human. `aletha verify lint` refuses a generated verify skill that holds one of these names. `.nvmrc` and `.node-version` stay free: the workflow pins Node 24 itself and reads neither.

## Changes

- `INITIAL_PROTECTED_PATHS` gains `**/.java-version`, `**/.sdkmanrc`, `**/.tool-versions`, `**/.python-version`, `**/.php-version` and `**/.go-version`.
- `aletha verify lint` reports each of these names, anywhere in the skill and in any case, as a protected name with the fix "the skill runs with the repo's own dependencies", one finding per path.
- `docs/architecture/init-policy.md` and `docs/architecture/verify-skill.md` name the files and the reason; the `verify-lint` and `verify-drive` feature maps say so too and were driven again.
- `.aletha/corrections.jsonl` gains one line (class `proof-filter-matches-nothing`, from #701).

## After merge

none

## Risks and deviations

- This repository's own `.aletha/policy.json` is unchanged, as the ticket asks: it has no such files today. A repository set up by `aletha init` before this change does not get the new patterns; it adds them to its policy by hand.
- `.agents/skills/verify-aletha/drivers/verify-lint.mjs` was added to the ticket's Scope after `start`, from the review: the `verify-lint` drive now runs `aletha verify lint` on a skill holding `.tool-versions`, `references/.python-version`, `.nvmrc` and `references/.node-version` and expects exactly two findings.

## Untested until merge

none
