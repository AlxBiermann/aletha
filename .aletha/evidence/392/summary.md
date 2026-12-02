## Summary

Ticket #392 asked for the first row swap of the self-hosting plan: the gate rows `feature-map` and `map-drift` now name the product's built-in checks `aletha/map-lint` and `aletha/map-drift` instead of calling Stage 0's script, and that script (`tools/gate/checks/feature-map.mjs`) is deleted. For a user of the repo nothing visible changes. Before deleting anything, the old and the new rows were run on this repo with `node tools/gate/launch.mjs --only feature-map,map-drift` in a `with-copy.mjs --git` copy: clean, with a placeholder (`TODO`) in a feature map, and with a covered file changed and committed without its map, once as is and once in CI's layout (`base/` judges a `pr/` worktree with `--root pr`); report, fix text and exit code were the same byte for byte in all six pairs (`diff` of the two transcripts: no difference). Those runs of the Stage 0 side are not stored as proofs, since the rows they ran are gone; the proofs P2 to P6 show the new rows. The check ids stay, so `AGENTS.md`'s `gate:feature-map` and `gate:map-drift` and the `aletha/feature-map` check run keep working.

## Changes

- `.aletha/gate.json`: the rows are `{ "id": "feature-map", "use": "aletha/map-lint", "group": "feature-map" }` and `{ "id": "map-drift", "use": "aletha/map-drift", "group": "feature-map" }`; their fix texts are now the built-ins' defaults, which are the old texts word for word.
- `tools/gate/run.mjs`: `feature-map` and `map-drift` left Stage 0's `CHECKS`; `tools/gate/checks/feature-map.mjs` and its test are deleted, and so is `bundleCheck` in `tools/lib/bundle.mjs`, whose only caller they were.
- `tools/gate/gate-json.test.mjs` lists the swapped rows and keeps holding every other row to `CHECKS`; red: a swapped id back as a Stage 0 row or in `CHECKS`, a swapped row with another built-in, a key of its own, missing or out of its place.
- `tools/lib/bundle-callers.test.mjs`: the two removed callers left its expected list; the runner's own pin now holds `runBundle`'s spawn line instead of the deleted `bundleCheck`.
- `tools/lib/proof-command.test.mjs` reads a `use` row as phase `static`, as the product does (it read every row without `phase` as `exec` and failed on the new rows).
- `packages/cli/src/gate/run-builtin.test.ts`: the test that compared the built-ins with Stage 0's two checks goes with them; the feature map `gate-run` says so and was driven again.
- Docs: `docs/architecture/self-hosting.md` (step 3 done for these two rows), `promote.md`, `gate.md`, `one-command.md`, `repo-contracts.md`, `base-judges-pr.md`; `packages/core/src/gate-config.test.ts` gains the rejecting case "map drift ok with 0 map files is red", which only the deleted Stage 0 test had.

## After merge

- This PR was judged by `main`'s rows (Stage 0); the new rows judge the PRs after it. In the next PR's run of the workflow `gate`, job `gate`, step `Gate, static phase`, expect the lines `✔ feature-map` and `✔ map-drift` as before. They are printed by `node base/tools/gate/launch.mjs --phase static --root pr`, that is by the default branch's `tools/vendor/aletha.mjs gate run`, which now runs `map lint` and `map drift --base refs/remotes/origin/main` itself in `pr/` instead of calling `node base/tools/gate/run.mjs --row feature-map|map-drift`. The output is the same, so the log does not show the difference; the first line of the step `Repo files, before install`, `judge: base/ at <sha>; judged: pr/ at <sha>`, names the commits.
- Your local check of a worktree: `node tools/gate/run.mjs --root <worktree>` no longer runs `feature-map` and `map-drift`. Run `node tools/gate/launch.mjs --phase static --root <worktree>` from the primary checkout on `main` instead (or in addition): it runs every row of `.aletha/gate.json`.

## Risks and deviations

- Scope grew beyond the ticket as written two weeks ago (edited on the issue before `start`, the rest after): `tools/lib/bundle.mjs` (`bundleCheck` would have been dead code), `tools/lib/bundle-callers.test.mjs`, `packages/cli/src/gate/run-builtin.test.ts` with the feature map `gate-run.md` (the parity test read Stage 0's two checks), `tools/lib/proof-command.test.mjs`, `packages/core/src/gate-config.ts` (a type comment) and `gate-config.test.ts` (review findings), and four more docs. `tools/gate/run.test.mjs` named neither check and is unchanged.
- One difference that no run here reaches: when the bundle exits 0 without its result line, Stage 0 printed `tools/vendor/aletha.mjs exited 0 without its result line (…)`, the built-in prints `aletha map lint exited 0 without its result line (…)` (or `map drift`). Both are red.
- Product comments still name Stage 0 as the source of the built-ins' texts (`packages/core/src/gate-config.ts`, the `BUILTINS` doc) and `bundleCheck` (`packages/cli/src/gate/run-exec.ts`); left as they are: the first is history, and the second is in the vendored bundle, so changing it would make `pnpm promote --check` report the bundle as stale until the next promote.

## Untested until merge

- The swapped rows judging a real pull request in CI: this PR is judged by `main`'s Stage 0 rows. P4 to P6 run the swapped config in CI's layout locally (a `pr/` worktree, `--root pr`): a map without its `## Gotchas` section or a covered file changed alone is red, a clean tree green, and a `pr/` whose own bundle always exits 0 is still red, so the built-ins judge `pr/` with the judge's bundle.
