## Summary

This PR re-promotes both vendored bundles from `main` at `e33b47d` with `pnpm promote`: the gate, the stop hook and the `ratchet` check of this repository now run the product code that merged since the last promote (#554). The most visible effect: a gate config may carry `stop.skip` (the old bundle refused the key, so #561 can be worked after this merges), and `aletha/no-unsafe-web-preferences` in the plugin bundle sees child windows and `createRequire`d electron. The promote guard of #559 admitted both bundles on its first real promote; this repository's static gate gives the same result lines with the old and the new bundles.

## Changes

- `tools/vendor/aletha.mjs` (CLI bundle): 1052382 → 1063174 bytes, sha256 `4842264195aaad2ff3b9a60a96c6b17d3164fc72b6a1a00408b11f6c6773b8fb` → `a300ebbfb7af7a65c2d164f46dda9702b4581969e12aed3c62b3b4db18dd5cae`. It gains all six commits to `packages/` since #554: `df54beda` (#555, message texts name the architecture section files), `0a6cf5ef` (#563, `hook stop` reads `stop.skip` and lets a stop through when every red check was cut off by the budget), `3276c0f7` (#564, `metrics fetch --max-calls`), `c71c6f24` (#566, `skills lint --root`, the built-in `aletha/skills` passes `--root .`), `7e451b7d` (#568, a quoted frontmatter value followed by a comment), `e33b47df` (#569, the change key of a submodule gitlink is `160000` plus its commit).
- `tools/vendor/eslint-plugin.mjs` (plugin bundle): 44710 → 49011 bytes, sha256 `2273b9cd81e219bf554a469c0bb67ef5f050ac1cad1714dd54c2b859dfd9796a` → `4a4b91bf58709036f9b51a54db8ab29585adb1913ae81d7d09f9e3c00fcf1d7b`. It gains one commit, `3276c0f7` (#564: `no-unsafe-web-preferences` sees `webPreferences` returned from `setWindowOpenHandler` and electron loaded through `createRequire`); the other five touch only `packages/cli` and `packages/core`, which the plugin does not import.
- `.agents/skills/verify-aletha/features/eslint-plugin-bundle.md`: `last_verified` set to 2026-11-28 after driving `eslint-plugin-bundle` on the new bundle (11 fixtures, messages identical to the sources); the map covers the plugin bundle, so `map-drift` asks for it in every promote.
- Old against new in a `with-copy.mjs --git` copy, each set of bundles committed and `origin/main` set to that commit: `pnpm gate --phase static` printed the same 17 result lines with both (all green except `evidence`, red by construction on the copy's branch `999`); `lint` and `ratchet` stay green, so the plugin's new rule forms find nothing new in this repository.

## After merge

none

## Risks and deviations

- Scope listed only the two bundles; the feature map `eslint-plugin-bundle.md` changes too because `map-drift` requires it for a changed bundle (it is an agent path).
- P2 and P3 were written into the ticket before `start` and tried on the old bundles of `main` at `7e451b7`: P2 exits 1 there (the hook prints a block whose reason names `stop: Unrecognized key: "skip"`), P3 finds 5 problems and no line 43; on the sources and on the new bundles both pass (P3: 7 problems, identical to the sources).
- A first old-against-new comparison that committed only the old bundles on top of the copy showed `map-drift` and `review` red for the old run: that was the probe's own diff against the copy's `origin/main`, not the bundle; the symmetric run above is the comparison.

## Untested until merge

- The proofs on the Linux runner (`gate-exec`); P2 runs the vendored hook in a scratch git copy and P3 runs ESLint with `typescript-eslint` from `node_modules`, both offline.
