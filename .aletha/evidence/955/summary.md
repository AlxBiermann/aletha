## Summary

#915 made the product (`aletha evidence …`) refuse any stray entry at the two folders no key
covers, `.aletha/evidence/` and `.delos/receipts/`. This brings the same rule to Stage 0's reader
`tools/lib/evidence-bundle.mjs`: `node tools/evidence.mjs run`, `rerun`, `rerun --check` and
`summary`, and `node tools/ticket.mjs coverage`, now refuse a stray file, dotfile, directory or
symlink there with the same line the product prints, ending in the `rm` command that removes it.
The gate's `evidence` row runs the vendored CLI, which gets the rule with its next promote.

## Changes

- Stage 0's `readBundle` refuses any entry directly under `.aletha/evidence/` that is not a ticket
  folder `<N>/`, and any entry under `.delos/receipts/` that is not a regular file `<N>.json` or
  `<N>.bundle.json`; a root that is a file or a symlink is refused as `no directory`.
- The refusals come first, before the bundle's own errors, and also when the ticket has no
  `evidence.json` yet.
- Both folders are listed with `lstat`, so a symlink is never followed; a path that needs quoting
  gets a shell-quoted `rm`.
- `recordedKeys` (`tools/review.mjs`), the keys `ship` checks a merge of `main` against, now stops
  with the bundle's errors instead of silently dropping every run's key when the bundle is invalid;
  `ship` then says the first of them (a stray with its `rm`) and merges `main` here. Its twin in
  `keep-current` (`recordedKeysAt`) fails closed the same way on a bundle that is no JSON.
- `packages/cli/src/evidence/unkeyed-roots.test.ts` runs both readers on the same trees (both
  roots absent, strays alone, strays next to a valid or an invalid bundle, roots that are no
  directory) and requires the same lines, so the two cannot drift apart.

## After merge

- The gate's `evidence` row (`tools/vendor/aletha.mjs`) refuses strays only after the vendored CLI
  is promoted again (`pnpm promote`, in its own PR); until then it does not.

## Risks and deviations

- Scope additions: `packages/cli/src/evidence/unkeyed-roots.test.ts` holds the parity test,
  because `tools/` never imports `packages/` (the same arrangement as `change-key.test.ts`);
  `.agents/skills/verify-aletha/features/evidence.md` covers that test; `tools/review.mjs`,
  `tools/ticket/keep-current.mjs` and their tests and `tools/ticket/catch-up.test.mjs` for the
  review's findings that both key readers dropped the runs' keys on an invalid bundle.
- An untracked stray left in a working tree (a Finder `.DS_Store` in `.aletha/evidence/`) now
  blocks `node tools/evidence.mjs` and `ship` until it is removed with the printed command. No
  checkout on this machine and nothing on `main` holds one today.

## Untested until merge

none
