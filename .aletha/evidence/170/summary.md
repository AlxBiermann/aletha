## Summary

The ticket asked `pnpm promote` to bundle the ESLint plugin as well, so that a gate check can load the plugin the same way it loads the CLI: as one promoted file under the protected `tools/`, never from the `packages/` sources it judges. `pnpm promote` now writes two files, `tools/vendor/trellis.mjs` (the CLI, as before) and the new `tools/vendor/eslint-plugin.mjs` (10230 bytes, sha256 `972c57a2413c96428bcd80b046dc825c36cae0bb5158ef85348f206d027dd794`, rules `no-comments` and `no-imperative-timers`), and `pnpm promote --check` checks both. Because `pnpm promote` always writes both, this PR also re-promotes the CLI: every CLI change merged since the last promote (#117) now reaches this repo's gate. Nothing in this repo's lint loads the plugin bundle yet; #171 does.

## Changes

- `pnpm promote` builds the CLI and the plugin, each from its named entry and tsconfig with every rolldown option on the command line, and prints one `promote: wrote …` line per bundle. It builds both before writing either, so a failed build writes nothing, and every error names its bundle.
- `pnpm promote --check` builds both into a temp directory and exits 1 naming each bundle that differs, with sizes and sha256 sums; the plugin bundle has the same guards as the CLI bundle (no rolldown warning, no module path outside the repo, nothing loaded but Node builtins; the plugin bundle loads nothing at all).
- The plugin bundle is plain `.mjs` that ESLint 10 loads as a flat-config plugin on Node 24 with type stripping switched off. A new verify feature, `eslint-plugin-bundle`, lints every fixture of `fixtures/eslint-plugin/node/` with the sources and with the bundle and requires identical messages and identical exports (`meta`, rules, `configs.node`); its map covers the bundle, so every later plugin promote has to drive it again.
- `tools/promote.mjs` exports `PLUGIN_BUNDLE` next to `BUNDLE`, and `BUNDLES` lists both.
- The CLI bundle is rebuilt from today's sources (369665 → 462886 bytes, sha256 `07512960bd29e64ea662ede611e1c536e7ab3ec8fe9c29fcc7525ea3a73851a5`); `main`'s `promote.mjs` builds exactly the same bytes from the same sources. What it changes in this repo's gate, all in `ratchet`: a failing `ratchet` lists the ESLint messages behind each count above the baseline (#167); `node tools/gate/checks/ratchet.mjs update` keeps a rule whose last violation was fixed in a new `"cleared"` list of `.trellis/baseline.json` instead of dropping it, and the gate's `ratchet` check now fails when a branch's baseline drops a rule `main`'s baseline knows (#169). The gate does not pass `--admit-new-rules`, so no new rule can enter the baseline through it yet (#171). `feature-map` and `map-drift` (`map lint`, `map drift`) have no source change since #117, and all three checks stay green on this branch.
- The re-promoted CLI also carries, without the gate calling them: `trellis gate codeowners` and the `agentPaths` policy keys (#124, #128), `trellis drive web` (#159, #165), `trellis gate run` with `--changed` and the built-in map checks (#172, #173, #174), `trellis hook stop` for Claude Code, omp, Cursor and Codex (#175, #176), `trellis ratchet update|check --admit-new-rules` (#169), and the evidence, identity, tracker and summary changes of #125, #127, #146, #155, #200 and #215.
- One gate test (`tools/gate/checks/ratchet.test.mjs`) runs the vendored CLI and expected the old `update` output; it now expects the `"cleared"` list.
- `docs/architecture.md` ("Stage 1", "Promote", "Reproducible bundle") names both bundles and why the plugin is bundled.

## After merge

none

## Risks and deviations

- The ticket was tightened before start: the plugin comparison through ESLint (P7) and its rejecting case (P8), P2 run with type stripping off, the Scope (the new driver, feature map and fixture config), and a sentence that this PR re-promotes the CLI, since `pnpm promote` writes both bundles and P1 requires both to be current.
- Re-promoting the CLI makes the gate use the current CLI: the `ratchet` changes above are its only effect on the gate. If you want this PR to change only the plugin bundle, it needs a promote that can write one bundle, which the ticket did not ask for.
- Scope grew after start by `tools/gate/checks/ratchet.test.mjs`: #169 merged while this was in progress, and its CLI change makes that test's expected baseline include `"cleared"`.
- A branch that ran `ratchet.mjs update` with the old bundle and dropped a fixed rule from its baseline turns red in `gate` once this merges, and merging `main` keeps the drop. The repair: `git checkout origin/main -- .trellis/baseline.json`, then `node tools/gate/checks/ratchet.mjs update`, which writes the `"cleared"` entry.
- A plugin change without a promote stays allowed, as for the CLI: the gate keeps the promoted plugin and `pnpm promote --check` names the lagging bundle. The `eslint-plugin-bundle` drive passes only while the bundle is current, so it belongs in promote PRs.
- `tools/promote.mjs` changes here, so CI's re-run of P1 uses this PR's own build code. For the CLI bundle I also ran `main`'s `tools/promote.mjs` against this branch's sources: it builds the same bytes (sha256 `07512960…`), so the refactor does not change how the CLI is bundled.
- If a PR that changes `packages/cli`, `packages/core` or `packages/eslint-plugin` merges before this one, P1 (`pnpm promote --check`) turns red here, and this branch needs `pnpm promote` again before it can merge.

## Untested until merge

none
