## Summary

You asked that a PR which changes `eslint.config.ratchet.js` can bring the counts its own change creates into the baseline. Until now the gate only admitted rules no baseline had seen, so a tightened threshold of a known rule (`max-lines` for test files, #613) could never enter. Now, on a branch whose ratchet config differs from its merge base, the gate and `node tools/gate/checks/ratchet.mjs update` lint the tree a second time with the merge base's config and admit what the config change adds. Code on the same branch that breaks only the changed threshold or a newly enabled rule is admitted too: review the `.aletha/baseline.json` diff of such a PR with that in mind, and keep config changes in PRs without other code. This PR also promotes both bundles.

## Changes

- `tools/gate/checks/ratchet.mjs`: on a changed config, writes the merge base's config to a scratch file under `.aletha/.cache/`, lints the same targets with the same plugin bundle, removes the file, and passes that report as `--admit-from` (the CLI option from #781) instead of `--admit-new-rules`.
- A changed threshold of a known rule enters through `update` (each count printed as `admitted by the config change: <file>: <rule> <old> → <new>`); a new rule still enters with all its counts, new code on the branch included; a violation the merge base's config also reports stays red.
- A merge-base config ESLint cannot load is red with ESLint's output; a config absent at the merge base admits nothing; `update` on a changed config no longer refuses with `no new rule`.
- The check accepts the `ratchet base: admitted by the config change: …` lines between `ratchet ok:` and `ratchet base ok:`, and no longer the `new rule … admitted` lines.
- `tools/lib/bundle-callers.test.mjs`: the pinned hash of `judge` and its mutation tests follow the new signature.
- Bundles: `pnpm promote` rebuilt both from the sources merged since the last promote (#758). `tools/vendor/aletha.mjs` gains #887 (evidence bundle `rounds.jsonl` for gated stops and red pre-push runs), #889 (`aletha init`'s ratchet rows run linters that write SARIF, one row per phase), #893 (`aletha init` detects the stacks `nuxt` and `vue`), #896 (`aletha init` detects the stack `solid`), #898 (Python lint preset: `aletha init` writes a ruff config with the thresholds and the ratchet runs ruff's SARIF) and #902 (`aletha hook stop` records each gated stop of a ticket session in `rounds.jsonl`); `tools/vendor/eslint-plugin.mjs` gains the presets `angular` with `aletha/no-unmanaged-subscribe` (#888) and `vue` with `aletha/no-derived-watch` (#894). #857 and #860 changed only a dev dependency and a fixture's tsconfig, nothing a bundle holds.
- The `eslint-plugin-bundle` feature: bundle configs `fixtures/eslint-plugin-bundle/angular-preset.config.mjs` and `vue-preset.config.mjs`, the two presets in its driver's `PRESETS` list and in its map; driven again, 17 fixtures with identical messages. This is all of #892, which this PR supersedes.
- Docs: `docs/architecture/ratchet.md` "Admitting a config change" (renamed from "Admitting a new rule", and its line in `docs/architecture.md`), the header comment of `ratchet.mjs`, and the gate paragraph of the `ratchet` feature map.

## After merge

none

## Risks and deviations

- `docs/architecture.md`, the `eslint-plugin-bundle` map and driver and its two new fixture configs were not in the ticket's Scope and are now: the index line names the renamed section, and the plugin bundle this promote rebuilds brings two presets its driver requires configs for. I added them to the issue's Scope.
- The gate in CI is `main`'s `ratchet.mjs`, so this PR is judged by the old admission; its own config is unchanged, so nothing is admitted either way.
- The second run lints the same tree, so a config change admits the violations of the changed rule that arrive with it on the same branch (for example max-params 4 → 3 plus a new function with 4 parameters is admitted). A test pins this; the ratchet docs say it and recommend config-only PRs.
- If #769 is still open when this merges, it admits `aletha/no-swallowed-catch` through `--admit-from`, with per-file `admitted by the config change:` lines instead of one `admitted:` line.

## Untested until merge

none
