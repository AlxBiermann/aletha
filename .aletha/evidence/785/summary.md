## Summary

The ticket asked for an upgrade path for repositories set up with `aletha init`: when a new `eslint-plugin-aletha` adds a rule to a preset their `eslint.config.ratchet.mjs` spreads (such as `aletha/no-swallowed-catch` in `node`), the planned `ratchet` row was red whatever the adopter did. The row now passes `--admit-new-rules-if-changed` (#784) with the ratchet config, `package.json` and every lockfile, so a branch that changes one of them and commits the new rule's counts is green, and a branch that changes none of them admits nothing. The row's `fix` names the new command that writes those counts. Repositories already set up get the new row through `aletha update`.

## Changes

- The `ratchet` row `aletha init` plans runs `<cli> ratchet check --eslint-json .aletha/.cache/ratchet-eslint.json --base refs/remotes/origin/main --admit-new-rules-if-changed eslint.config.ratchet.mjs package.json pnpm-lock.yaml package-lock.json npm-shrinkwrap.json yarn.lock bun.lock bun.lockb`. The policy `init` writes protects each of these paths (`**/eslint.config.*`, `**/package.json`, the lockfile patterns), so an admission rides on a change a human merges; a test holds both facts.
- `ratchetCommands` gains `admit`: the same ESLint call, then `<cli> ratchet update --eslint-json .aletha/.cache/ratchet-eslint.json --admit-new-rules`.
- The row's `fix` ends with: after upgrading eslint-plugin-aletha or turning a rule on in eslint.config.ratchet.mjs, admit the new rule's existing violations with `<admit command>` and commit .aletha/baseline.json in the same change.
- `docs/architecture/init-gate.md`: the row in the table, a fifth step (upgrading the plugin) and two limits (a rule turned on with no count stays new, so a later change to a listed path admits its first violations too; only root-level manifest and lockfiles count).
- Checked by hand, not part of the proofs: a repository set up with `origin/main`'s CLI shows `will be replaced: .aletha/gate.json` and `update: behind: .aletha/gate.json` under `aletha update --check`; `aletha update` then rewrites only `.aletha/gate.json` and `.aletha/installed.json`. With a locally changed `.aletha/gate.json` it shows `changed locally` and prints the diff of the new row instead.

## After merge

none

## Risks and deviations

- `init-gate.ts` lists the lockfiles itself instead of reading `PACKAGE_MANAGERS`: `init-detect.ts` imports from `init-gate.ts`, and the import back made a cycle the `boundaries` gate refuses. A test in `init-gate.test.ts` fails when the two lists differ.
- A workspace package's own `package.json` or lockfile does not count; a plugin upgrade changes the root lockfile.

## Untested until merge

none
