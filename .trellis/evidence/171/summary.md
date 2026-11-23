## Summary

The ticket asked to turn on the `node` preset of our own ESLint plugin for this repo, through the ratchet, without the gate ever running plugin code from `packages/`. The ratchet now also checks `trellis/no-imperative-timers`. It loads the plugin only from the promoted bundle `tools/vendor/eslint-plugin.mjs` of the checkout that judges, so in CI that is `main`'s bundle. `trellis/no-comments` stays off, as one line you can flip later. For an agent this means: code that adds `setTimeout`, `setInterval` or `setImmediate` under `packages/` or `tools/` turns the gate red. The message names the file and line and the rule's fix (wait on the event, or pass `AbortSignal.timeout(ms)` to the call that waits). The agent cannot raise the baseline to get past it.

## Changes

- `eslint.config.ratchet.js` spreads the plugin's `node` preset next to the size and complexity thresholds. The line that keeps comments allowed is `"trellis/no-comments": "off",`: the ticket's default until you decide on #16. The comment above it says so.
- The config imports the plugin from the path in `TRELLIS_ESLINT_PLUGIN`, which the gate sets to the judging checkout's `tools/vendor/eslint-plugin.mjs`. Without the variable (a hand run) it uses its own checkout's bundle, never `packages/eslint-plugin/src`. A missing judge bundle is red and names `pnpm promote`.
- New rules enter the baseline only together with a config change. The gate passes `--admit-new-rules` only when `eslint.config.ratchet.js` differs from its merge base with `origin/main`, and such a PR always waits for you. On such a branch `node tools/gate/checks/ratchet.mjs update` prints `admitted: <rule> <n> count(s) in <m> file(s)`, and a second run refuses with `no new rule`.
- Nothing was admitted into `.trellis/baseline.json`. #282 removed the only two timer reports (both in `packages/cli/src/gate/run-exec.ts`) before this PR, so no file needed an entry and there is no follow-up fix ticket for timers.
- The ratchet's output shows its scratch ESLint file as `<eslint json>` instead of a random temp path.
- `AGENTS.md` (the `gate:ratchet` row), `docs/architecture.md` (Gate architecture and the module map) and the feature maps `ratchet`, `eslint-node-preset` and `eslint-plugin-bundle` say where the plugin comes from, when rules are admitted, and the limits below. Only the maps' text changed; nothing they cover changed.

## After merge

- To require comment-free code here later, change that one line in `eslint.config.ratchet.js` to `"trellis/no-comments": "error",` in a PR, then run `node tools/gate/checks/ratchet.mjs update` there. In a copy of this branch that admitted 2,086 counts in 126 files (proof P5). Until #283 is done, that PR's own `gate` check could still be red, as described under Risks.

## Risks and deviations

- No re-promote, a change to the ticket before start. `main`'s bundles already have the ratchet's message lines, `--admit-new-rules` and both plugin rules (proof P7), and a re-promote here would go stale with every product merge while this PR waits. `pnpm promote --check` still reports `tools/vendor/trellis.mjs` as lagging the CLI sources (metrics and evidence commands, nothing the ratchet uses).
- A rule counts as known only once the baseline has a count or a `cleared` entry for it. `trellis/no-imperative-timers` has neither, so it stays "new": a later PR that changes the ratchet config would also admit timers added in that PR. That PR waits for you anyway.
- On a branch that changed the config, `ratchet.mjs update` always adds `--admit-new-rules` and refuses when nothing is new. So lowering the baseline there waits until the config change is on `main`.
- The judge is `main`'s `ratchet.mjs`. A PR that first enables a rule with existing violations is judged by code that may not admit yet, and this PR's own `gate` run admits nothing. #283 tracks the general case.
- When a new timer is found, the gate's generic `fix:` line still talks about splitting functions. The rule's own fix text and the note about `--admit-new-rules` sit above it. That line is in `tools/gate/run.mjs`, outside this ticket; #310 (Backlog) fixes it.
- Because the review asked for it, admission now fails closed: if git cannot compare the config with the merge base, nothing is admitted. The scope grew by the three feature maps above.

## Untested until merge

- The `gate` job loading `base/tools/vendor/eslint-plugin.mjs` through `TRELLIS_ESLINT_PLUGIN`, and passing `--admit-new-rules`. That only runs from `main` after the merge. On this PR, `main`'s judge loads this branch's own (unchanged) bundle through the fallback.
