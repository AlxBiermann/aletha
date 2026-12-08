## Summary

The ticket asked for an upgrade path for repositories that adopted Aletha: when a new `eslint-plugin-aletha` brings a new rule into `configs.node`, their `ratchet` row (`check --base`) had no way to accept a baseline that admitted the rule's existing counts, and passing `--admit-new-rules` always would admit new rules in any PR. `aletha ratchet check --base <ref>` now takes `--admit-new-rules-if-changed <path…>`: it admits new rules only when one of the listed paths (the lint config, the lockfile) differs from the merge base with `<ref>`, the rule this repo's own gate already follows for `eslint.config.ratchet.js`. `aletha init` does not pass it yet; #785 wires it into the ratchet row.

## Changes

- `check --base <ref> --admit-new-rules-if-changed <path…>` behaves as `--admit-new-rules` when a listed path differs from Git's merge base of `HEAD` and `<ref>`, working tree included. It first prints `ratchet base: <path> differs from the merge base with <ref>: new rules are admitted` (several: `<path>, <path> differ`).
- A path is changed when the merge base's tree and `HEAD`'s, or `HEAD`'s and the index, hold different objects for it (an edit, a deletion, either name of a rename), when a tracked file under it differs in the working tree both byte for byte and from what checking out its index entry writes (`git cat-file --filters`), or when it holds an untracked file git does not ignore. A branch that only changes `.gitattributes` (`text`, `eol=crlf`) does not make an unchanged file count, nor does `core.autocrlf`. A path absent on both sides is unchanged, and a change that only `<ref>` made after the merge base does not count.
- Nothing changed: nothing is admitted, and the refusal's note reads `… a rule just turned on is admitted only along with a change to <path>, in a change the owner merges`. Without a merge base the line `ratchet base: no merge base of HEAD and <ref>: new rules are not admitted` comes first and nothing is admitted. A known rule's rise fails either way.
- Refused with exit 1 before anything is judged: without `--base`; next to `--admit-new-rules`, `--files` or `--admit-from`; a path that is empty, starts with `-`, is absolute, or is the working directory itself (`.` would admit on any change) or outside it.
- The git runs of `ratchet check --base` now leave out `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE` and kin, as the session-start hook already did. `gitEnv` moved from `packages/cli/src/hook/fingerprint.ts` to `packages/core/src/git-env.ts`. That move added five files to the ticket's Scope: `git-env.ts`, the core index, `fingerprint.ts`, `start.ts` and the `hook-stop` feature map.

## After merge

none

## Risks and deviations

- The changed test differs from the ticket's single `git diff --quiet <merge base> -- <path>`: that command reads the working tree through git's clean filter, so a branch adding only a `.gitattributes` made a byte-identical CRLF file count as changed in a fresh clone (review finding). Untracked files count as changed too: `git diff` does not see a new, not yet added config, which is present on one side only and so changed by the ticket's own rule. Ignored files do not count.
- A path that starts with `-` reaches the check only as `--admit-new-rules-if-changed=-x`; written as a separate argument, commander reads it as an unknown option and refuses it with its own message.
- A smudge filter configured only on one machine (not in the repository) makes `git cat-file --filters` write what that machine checks out. A local run there can then see a file as unchanged that CI, without the filter, sees as changed. This is accepted: CI's run decides.

## Untested until merge

none
