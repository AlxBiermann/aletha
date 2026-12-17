## Summary

A repository can now make the Delos receipt check (#585) part of its gate with one row in its protected `.aletha/gate.json`: `{ "id": "delos", "use": "aletha/delos-receipt", "minIsolation": "container" }`. The row runs `aletha receipt check --min-isolation <level>` with the CLI that runs the gate, like the other built-ins: static, in full under `--changed`, so it runs in `gate run`, `pre-push`, CI's static job and the stop hook (a repository that wants it only at push time names its id in `stop.skip`). This repository adds no such row; it runs no Delos and pins no key.

## Changes

- `BUILTINS` in `packages/core/src/gate-config.ts` gains `aletha/delos-receipt`: arguments `receipt check --min-isolation <minIsolation, default none>`, green only with a line starting `receipt ok: `, default fix `follow the fix in the receipt line above; for a new receipt run delos run or MCP verify_run, then commit .delos/receipts/<N>.*`.
- New option `minIsolation` (`none`, `process`, `container`, `gvisor`, `microvm`), refused at any other level (`checks.<i>.minIsolation: must be one of …`) and on any other row (`only with use aletha/delos-receipt`).
- `ISOLATIONS` and `Isolation` move from `delos-receipt.ts` to `gate-config.ts`, which `delos-receipt.ts` already imports; importing the other way would be a module cycle that breaks at load time. The public exports of `@aletha/core` stay the same.
- `tools/lib/bundle-callers.test.mjs` pins the new entry and the table's new sha256, and allows `receipt check` (it reads the receipt and bundle files and asks git; it loads no code of the tree it judges).
- Gate config tests share setup and exact error checks. They cover all five isolation levels, invalid levels, the option on other checks, the refusal of `autofix` and the command with or without a separate state root.
- Through `gate run`, the row is green off a ticket branch, red with `receipt receipt-missing` on one without a receipt, and passes `--min-isolation` through (`packages/cli/src/gate/run-builtin.test.ts`).
- Docs: `docs/architecture/delos-receipt.md` (how to enable it), `gate-runner.md`, `promote.md` (allow-list); feature maps `gate-run` and `delos-receipt` updated and driven again.

## After merge

none

## Risks and deviations

- Scope grew by four files, listed on the issue: `packages/core/src/delos-receipt.ts` and `packages/core/src/index.ts` to avoid the import cycle, the feature map `.agents/skills/verify-aletha/features/delos-receipt.md` that covers `delos-receipt.ts`, and `.aletha/baseline.json` to lower the line limit for `gate-config.test.ts` after sharing test setup.
- `tools/lib/bundle-callers.test.mjs` is protected, so this PR waits for the owner's merge.
- The built-in inherits the refusal of unprotected keys on the base from `receipt check` (#987).
- The bundled `tools/vendor/aletha.mjs` is unchanged: it takes the new built-in on the next promote.

## Untested until merge

none
