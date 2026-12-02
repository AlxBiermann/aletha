## Summary

Ticket #394 asked for the next row swap of the self-hosting plan: the gate rows `dead-code`, `repo-files`, `secrets` and `actions-pinned` now run the judge's own scripts (`tools/gate/checks/<id>.mjs --root <judged tree>`) instead of Stage 0's runner, which lost the four checks. `dead-code` moves too, as the ticket asked once #114 had merged (PR #445). Before anything was deleted, old and new rows ran side by side on ten trees, locally and in CI's layout (a `pr/` whose own scripts always pass, uninstalled and installed): same report, `fix:` lines and exit code in all 30 pairs, except the stack frames under the same error line when a check throws. Row ids, phases and fix texts stay, so `pnpm gate` and CI look as before.

## Changes

- `.aletha/gate.json`: the rows `dead-code`, `repo-files`, `secrets` and `actions-pinned` run `node "$ALETHA_GATE_JUDGE/tools/gate/checks/<id>.mjs" --root "$ALETHA_GATE_ROOT"`; `phase` and `fix` are unchanged.
- The four check modules run on their own: each calls its own `check(root)` through `tools/gate/checks/tool.mjs`, the helper #393 added for `typecheck.mjs` and `test.mjs`, extended with `rowResult` and `checkRow` instead of a second helper `main.mjs`. Findings and exit 1; nothing (a skip: its reason) and exit 0; a thrown error red with its stack; wrong arguments exit 2 with the usage.
- `tools/gate/run.mjs`: the four left `CHECKS`; its `--row` uses the same `rowResult`. `tools/gate/checks/dead-code.json` lists the four scripts as `script` entries.
- `tools/gate/gate-json.test.mjs` pins the four rows whole; red: one back as a Stage 0 row or in `CHECKS`, the judged tree's script, the judge's without `--root`, another fix or phase, a missing row. Its Stage 0 cases now use `agents-md` and `codeowners`.
- `tools/gate/checks/tool.test.mjs` (new) runs the four scripts as the rows do: findings only, the judge's script and not the tree's copy, silent pass, skip reason, a thrown error, the usage refusals.
- `tools/gate/run.test.mjs`, `tools/gate/run-report.test.mjs` and `packages/cli/src/gate/run.test.ts` name `skills` where they need a check of Stage 0's registry and named `secrets`; the feature map `gate-run` says so and was driven again.
- Docs: `docs/architecture/security-checks.md`, `gate.md`, `one-command.md`, `self-hosting.md` (step 3).

## After merge

- In the next PR's run of the workflow `gate`, job `gate`, check the step `Repo files, before install`: after `judge: base/ at <sha>; judged: pr/ at <sha>` it prints `✔ repo-files`, an empty line and `gate: GREEN`, now from `node base/tools/gate/checks/repo-files.mjs`, still before `Install pr/`. In the step `Gate, static phase` expect `✔ dead-code`, `✔ repo-files`, `✔ secrets` and `✔ actions-pinned` in their places as today; a red one shows the same findings and `fix:` line as before.
- For your local check of a worktree, `node tools/gate/run.mjs --root <worktree>` no longer runs these four; run `node tools/gate/launch.mjs --phase static --root <worktree>` from the primary checkout on `main` instead.

## Risks and deviations

- Scope differs from the ticket as first written (edited before `start`): `tool.mjs` is extended instead of a new `main.mjs` and `main.test.mjs` (one convention, as #393 set it); `dead-code` moves; `dead-code.json`, `run.test.mjs`, `run-report.test.mjs`, `packages/cli/src/gate/run.test.ts` with the map `gate-run.md`, and three more docs were added. `tools/ci/workflow-judge.test.mjs` is unchanged and green: the `repo-files` step's command is the same.
- The side-by-side runs are not stored as proofs (the old rows are gone). Trees: clean; `CLAUDE.md`; two paths differing only by case; a tracked `node_modules` file; a token in a tracked file and in an evidence transcript; an action by tag; an unused export; hostile names and contents (a newline, quotes, leading dashes, `$(touch PWNED)` in names, symlinks to `/etc/hosts`, one as a workflow, a 3 GiB sparse file, a binary with a token); a name that is not UTF-8. Nothing ran from a judged tree (no `PWNED`).
- Kept as it was: `actions-pinned` reads a workflow that is a symlink through the link (it judged `/etc/hosts` as YAML), `secrets` skips symlinks and reports a file over 2 GiB as unreadable. A thrown error's stack now names `tool.mjs` frames instead of `run.mjs` ones.

## Untested until merge

- The swapped rows judging a real pull request in CI's job `gate`: this PR is judged by `main`'s Stage 0 rows there. P4 to P8 run CI's layout locally (a `base/` and a `pr/` worktree, nothing installed in either except P7's `pr/`, `pr/`'s own four scripts replaced by `process.exit(0)`). The Ubuntu runner was not used.
