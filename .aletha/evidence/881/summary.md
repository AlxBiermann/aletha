## Summary

A repository can now make the Delos receipt check (#585) part of its gate with one row in its protected `.aletha/gate.json`: `{ "id": "delos", "use": "aletha/delos-receipt", "minIsolation": "container" }`. The row runs `aletha receipt check --min-isolation <level>` with the CLI that runs the gate, like the other built-ins: static, in full under `--changed`, so it runs in `gate run`, `pre-push`, CI's static job and the stop hook (a repository that wants it only at push time names its id in `stop.skip`). This repository adds no such row; it runs no Delos and pins no key.

## Changes

- `BUILTINS` in `packages/core/src/gate-config.ts` gains `aletha/delos-receipt`: arguments `receipt check --min-isolation <minIsolation, default none>`, green only with a line starting `receipt ok: `, default fix `follow the fix in the receipt line above; for a new receipt run delos run or MCP verify_run, then commit .delos/receipts/<N>.*`.
- New option `minIsolation` (`none`, `process`, `container`, `gvisor`, `microvm`), refused at any other level (`checks.<i>.minIsolation: must be one of …`) and on any other row (`only with use aletha/delos-receipt`).
- `ISOLATIONS` and `Isolation` move from `delos-receipt.ts` to `gate-config.ts`, which `delos-receipt.ts` already imports; importing the other way would be a module cycle that breaks at load time. The public exports of `@aletha/core` stay the same.
- `tools/lib/bundle-callers.test.mjs` pins the new entry and the table's new sha256, and allows `receipt check` (it reads the receipt and bundle files and asks git; it loads no code of the tree it judges).
- Tests: the option's levels and refusals (`packages/core/src/gate-config.test.ts`); through `gate run`, the row is green off a ticket branch, red with `receipt receipt-missing` on one without a receipt, and passes `--min-isolation` through (`packages/cli/src/gate/run-builtin.test.ts`).
- Docs: `docs/architecture/delos-receipt.md` (how to enable it), `gate-runner.md`, `promote.md` (allow-list); feature maps `gate-run` and `delos-receipt` updated and driven again.

## After merge

none

## Risks and deviations

- Scope grew openly by three files, added to the issue: `packages/core/src/delos-receipt.ts` and `packages/core/src/index.ts` (the move of `ISOLATIONS`, to avoid the import cycle), and the feature map `.agents/skills/verify-aletha/features/delos-receipt.md`, which covers `delos-receipt.ts`.
- `tools/lib/bundle-callers.test.mjs` is protected, so this PR waits for the owner's merge.
- #983 (PR #987: `receipt check` refuses unprotected keys on the base) changes `receipt check` itself; the built-in calls that command, so it inherits that rule once #987 merges, with no change here. #987 also edits the imports of `delos-receipt.ts`, the exports of `index.ts` and `docs/architecture/delos-receipt.md` next to this PR's hunks; whichever merges second resolves that by hand, keeping both sides.
- The bundled `tools/vendor/aletha.mjs` is unchanged: it takes the new built-in on the next promote.

## Untested until merge

none
