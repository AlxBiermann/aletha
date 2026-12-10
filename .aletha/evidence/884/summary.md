## Summary

`aletha receipt check` (#585) trusts the public keys under `.delos/keys/` on the base branch, so an agent that could merge a key of its own could sign its own receipts. The policy `aletha init` writes into a new repository now lists `.delos/keys/**` among its protected paths, so pinning a key waits for a human merge. Receipts under `.delos/receipts/` and `.delos/config.json` stay with the agent. The entry is written whether or not the repository uses Delos; a pattern that matches no file costs nothing.

## Changes

- `INITIAL_PROTECTED_PATHS` in `packages/core/src/init-policy.ts` gains `.delos/keys/**`, next to `.aletha/policy.json` and `.aletha/gate.json`.
- A test in `packages/core/src/init-policy.test.ts` shows that the new policy protects `.delos/keys/local/alex.pub`, `.delos/keys/delos-eu/bundles.pub` and, as matching ignores case, `.DELOS/Keys/local/x.pub`, and does not protect `.delos/receipts/12.json`, `.delos/receipts/12.bundle.json`, `.delos/config.json` or `.delos/keysx/a.pub`.
- `docs/architecture/init-policy.md` lists the entry and its reason, and says how `aletha update` handles an existing policy.

## After merge

none

## Risks and deviations

- Existing repositories: `aletha update` adds the entry only to a `.aletha/policy.json` that nobody changed since Aletha wrote it, by replacing the file with the new rendering. A policy changed locally (for example one with `codeOwner` set) is kept and reported `changed locally`, with the difference shown, and the owner adds `.delos/keys/**` by hand. The ticket asks only for `init`; bringing the entry to older policies, and to this repository's own `.aletha/policy.json`, which lacks it too, is #983.
- A repository's `CODEOWNERS` gets the new line once it sets `codeOwner` and regenerates it from the policy; nothing changes in that generator.
- The bundled `tools/vendor/aletha.mjs` is unchanged: it takes the new list on the next promote.

## Untested until merge

none
