## Summary

The change key and `sourceHash` leave out `.aletha/evidence/` and `.delos/receipts/`, but nothing
checked what those folders hold, so a file there could change after review and proofs without
making them stale. Now every `aletha evidence` command that reads the record (`run`, `rerun`,
`check`, `summary`) refuses any entry directly under `.aletha/evidence/` that is not a ticket
folder `<N>/`, and any entry under `.delos/receipts/` that is not a regular file `<N>.json` or
`<N>.bundle.json`. Each refusal names the path and ends with `. Fix: remove it: rm <path>`.

## Changes

- `aletha evidence run`, `rerun`, `check` and `summary` exit 1 on a stray file, dotfile (such as
  `.DS_Store`), directory or symlink directly under `.aletha/evidence/`, also before the first run.
- The same commands exit 1 on any entry under `.delos/receipts/` but a regular file `<N>.json` or
  `<N>.bundle.json`: a directory with a receipt name, a symlink, or `.delos/receipts` itself as a
  file or symlink is refused too; the receipt pair Delos writes is accepted.
- The rule is the pure `unkeyedRootIssues` in `packages/core/src/evidence.ts`; the CLI lists both
  folders with `lstat`, so a symlink is never followed.
- Two test cases and one drive case that put a screenshot at `.aletha/evidence/media/` now put it
  in another ticket's folder (`.aletha/evidence/2/`), so they still reach the artifact refusal
  they test.

## After merge

none

## Risks and deviations

- Stage 0 (`tools/lib/evidence-bundle.mjs`, used by `node tools/evidence.mjs` and the gate's
  `evidence` check) does not get the rule here: it is protected, so it is filed as #955 (blocked by
  this ticket, owner merge) and this PR merges without a human. Until #955 lands, only the product
  (`aletha evidence …`) refuses strays.
- Scope additions: `packages/core/src/index.ts` (exports the rule),
  `packages/cli/src/evidence/artifacts.test.ts` and `packages/cli/src/evidence/page.test.ts` (their
  fixture file sat at the evidence root), and `.agents/skills/verify-aletha/drivers/evidence.mjs`
  (drives the new refusal; its symlink case also sat at the root). `packages/cli/src/evidence/check.ts`
  left the Scope: `check` gets the rule through `readBundle`.
- An untracked stray left in a working tree (a Finder `.DS_Store` in `.aletha/evidence/`) now
  blocks `aletha evidence` until it is removed with the printed command.

## Untested until merge

none
