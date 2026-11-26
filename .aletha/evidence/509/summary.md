## Summary

The ticket asked to move this repository's own ratchet baseline from counts only (schema 1) to measured values (schema 2), with the vendored bundle as it is on `main`. The four commands of the ticket ran once; `ratchet update` printed `0 count(s) lowered, 45 measured value(s) written (schema 2), 46 violation(s) remain`. From now on a function or file in `packages/` or `tools/` that is already over a threshold cannot grow past its recorded value: the gate's `ratchet` row turns red with `<file>: <rule> value <new> > <old> allowed`. Values are compared by position in each file's sorted list per rule, not by function: when the largest violation of a file is removed, a smaller one of the same rule may grow up to the removed value in the same change.

## Changes

- `.aletha/baseline.json` is schema 2: next to the unchanged `counts` it holds `values` for 21 files (19 `complexity`, 5 `max-depth`, 1 `max-lines`, 1 `max-lines-per-function` entries, 45 values in all); no count was raised or lowered (`counts` before and after compared with `jq -S .counts` and `diff`: identical). The one violation without a value is `aletha/no-imperative-timers` in `tools/identity/token-file.test.mjs`, a `node` preset rule that carries no measured value.
- `docs/architecture/ratchet.md`: the sentence that said this repository's baseline is "still schema 1" now says it is schema 2 since #509 and stands next to the schema description; the "Limits" bullet keeps only the limits.

## After merge

none

## Risks and deviations

- A ticket branch started before this merge still has the schema 1 baseline. Once `origin/main` carries this PR, the product refuses that branch's baseline over the schema 2 base (`ratchet check failed: .aletha/baseline.json is schema 1 and refs/remotes/origin/main:.aletha/baseline.json is schema 2: the measured values would be dropped`). The fix is merging `main`, which `ship` does by itself as its first step, so a branch that did not touch `.aletha/baseline.json` needs no action at all. A branch that lowered its own baseline (schema 1) may conflict in that file on the merge: keep `main`'s file and run `node tools/gate/checks/ratchet.mjs update` once, which lowers counts and values together.
- No test needed a change: the one test that reads the committed file (`packages/cli/src/ratchet/ratchet.test.ts`, "this repository's committed baseline (schema 1 or 2) is valid for the product") already accepts schema 2 and passes on it (1 passed). No code or test on `main` assumes schema 1 for the committed file.
- Two texts outside this ticket's Scope still say this repository's baseline is schema 1 or that counts do not measure size: the header comment of the protected `tools/gate/checks/ratchet.mjs` ("The counts do not measure size: a function already over a threshold can grow further (#116)") and the feature map `.agents/skills/verify-aletha/features/ratchet.md` ("This repository's own `.aletha/baseline.json` therefore stays schema 1 until a promote carries #116"). Both are now out of date; `tools/` is untouched as the ticket demands, and changing the feature map would need its feature re-driven. The orchestrator decides whether a ticket is filed.
- The ticket called `.aletha/baseline.json` a protected path; in `.aletha/policy.json` it is an agent path, but `.github/CODEOWNERS` lists it, so the owner reviews it. The ticket text was corrected before `start`.

## Untested until merge

- P3's probe uses `perl -0pi` in a scratch copy; perl is on plain Ubuntu runners, but the proof has only run on macOS.
