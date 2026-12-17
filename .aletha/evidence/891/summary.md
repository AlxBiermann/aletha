## Summary

Bring the public CLI reference in line with `aletha ratchet check --help`, `aletha ratchet update --help` and `aletha init detect`. Readers can now choose the right lint input and see which options apply to each subcommand. Only the documentation changes.

## Changes

- Explain how to use ESLint JSON, SARIF logs or both with the same baseline.
- Describe how `check` compares baselines, admits new rules conditionally and checks individual files.
- Explain how `update` creates a baseline, admits new rules and records measured values.
- Document `--admit-from <file>` on both subcommands as the previous config's ESLint report, not a Git ref.
- Show the full Node fallback line, including `@angular/core`, `nuxt`, `vue` and `solid-js`.

## After merge

none

## Risks and deviations

The ticket's P2 command alone would match every line if the example were missing. The proof first
requires a nonempty fallback in the example, then runs the ticket command and checks the full CLI
line.

## Untested until merge

none
