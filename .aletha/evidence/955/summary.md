## Summary

#915 made the product (`aletha evidence …`) refuse any stray entry at the two folders no key
covers, `.aletha/evidence/` and `.delos/receipts/`. This brings the same rule to Stage 0's reader
`tools/lib/evidence-bundle.mjs`, which `node tools/evidence.mjs` and the gate's `evidence` check
use. A stray file, dotfile, directory or symlink there now turns the `evidence` check red in this
repo too, with the same line the product prints, ending in the `rm` command that removes it.

## Changes

- Stage 0's `readBundle` refuses any entry directly under `.aletha/evidence/` that is not a ticket
  folder `<N>/`, and any entry under `.delos/receipts/` that is not a regular file `<N>.json` or
  `<N>.bundle.json`; a root that is a file or a symlink is refused as `no directory`.
- The refusals come first, before the bundle's own errors, and also when the ticket has no
  `evidence.json` yet.
- Both folders are listed with `lstat`, so a symlink is never followed; a path that needs quoting
  gets a shell-quoted `rm`.
- `packages/cli/src/evidence/unkeyed-roots.test.ts` runs both readers on the same trees and
  requires the same lines, so the two cannot drift apart.

## After merge

none

## Risks and deviations

- Scope addition: `packages/cli/src/evidence/unkeyed-roots.test.ts` holds the parity test, because
  `tools/` never imports `packages/` (the same arrangement as `change-key.test.ts`).
- An untracked stray left in a working tree (a Finder `.DS_Store` in `.aletha/evidence/`) now turns
  the gate's `evidence` check red until it is removed with the printed command. No checkout on this
  machine and nothing on `main` holds one today.

## Untested until merge

none
