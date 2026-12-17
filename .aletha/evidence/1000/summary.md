## Summary

`aletha init` now applies the presets of every stack it finds in the root manifest. A Vite + React app with a Solid widget keeps React's `no-use-effect` rule and gains Solid's rules. The first match still decides which single stack to use for a fixture or verifier.

## Changes

- `aletha init detect` lists all matching stacks and their dependency facts on the existing `stack:` line. Single-stack output is unchanged.
- `aletha init` and `aletha init --local` apply matching presets once each in the order `react`, `electron`, `solid` after `node`. Next and Vite + React together add `react` only once.
- `aletha update --check` reports a stale ratchet config when a second stack adds a preset. `aletha update` replaces the untouched config with the combined rules.

## After merge

none

## Risks and deviations

- Mixed projects can see new findings from rules that were missing before. `init` still keeps existing configs; use `aletha update --check` to inspect changes.
- Expanded the ticket scope before editing to cover the shared setup inputs, both config writers, local tests, the detection documentation, and the affected CLI drivers and feature maps. The frozen criteria and ratchet baseline are unchanged.

## Untested until merge

none
