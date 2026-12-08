## Summary

The ticket asked for an upgrade path for repositories that adopted Aletha: when a new `eslint-plugin-aletha` brings a new rule into `configs.node`, their `ratchet` row (`check --base`) had no way to accept a baseline that admitted the rule's existing counts, and passing `--admit-new-rules` always would admit new rules in any PR. `aletha ratchet check --base <ref>` now takes `--admit-new-rules-if-changed <path…>`: it admits new rules only when one of the listed paths (the lint config, the lockfile) differs from the merge base with `<ref>`, the rule this repo's own gate already follows for `eslint.config.ratchet.js`. `aletha init` does not pass it yet; #785 wires it into the ratchet row.

## Changes

- `check --base <ref> --admit-new-rules-if-changed <path…>` behaves as `--admit-new-rules` when a listed path differs from Git's merge base of `HEAD` and `<ref>`, working tree included, after the line `ratchet base: <path> differs from the merge base with <ref>: new rules are admitted` (several: `<path>, <path> differ`).
- A path is changed when `git diff --quiet <merge base> -- <path>` (literal pathspec) exits 1 (an edit, staged or not, a deletion, the old name of a rename) or when it holds an untracked file git does not ignore; absent on both sides is unchanged. A change that only `<ref>` made after the merge base does not count.
- Nothing changed: nothing is admitted, and the refusal's note reads `… a rule just turned on is admitted only along with a change to <path>, in a change the owner merges`. Without a merge base the line `ratchet base: no merge base of HEAD and <ref>: new rules are not admitted` comes first and nothing is admitted. A known rule's rise fails either way.
- Refused with exit 1 before anything is judged: without `--base`; next to `--admit-new-rules`, `--files` or `--admit-from`; a path that is empty, starts with `-`, is absolute or leads outside the working directory.

## After merge

none

## Risks and deviations

- Untracked files count as changed, beyond the ticket's `git diff --quiet` definition: `git diff` does not see a new, not yet added config, which is present on one side only and so changed by the ticket's own rule. Ignored files do not count.
- A path that starts with `-` reaches the check only as `--admit-new-rules-if-changed=-x`; written as a separate argument, commander reads it as an unknown option and refuses it with its own message.

## Untested until merge

none
