## Summary

The ratchet's rule stays "violation counts only go down". Until now that also meant a lint rule turned on after the baseline existed could never enter it, so the PR that enabled the rule stayed red. This ticket adds one narrow way up: `trellis ratchet update --admit-new-rules` writes the counts of rules the baseline has never seen and prints each one, and `trellis ratchet check --base refs/remotes/origin/main --admit-new-rules` accepts those counts against the base branch. A rule the baseline already knows can never rise this way. This repo's own `pnpm gate` does not change: the gate runs the promoted bundle, which is not re-promoted here, and `tools/gate/checks/ratchet.mjs` and `.trellis/baseline.json` are untouched (#171 wires the flag into the gate).

## Changes

- `update --admit-new-rules` prints one line per new rule, for example `admitted: prefer-const 1 count(s) in 1 file(s)`, and writes their counts; counts of known rules may still go down in the same run.
- It refuses the whole run (nothing written, nothing admitted) when a rule the baseline knows grew, and refuses with `no new rule` when nothing is new, so a second run changes nothing.
- A rule is known when any file has a count for it or when it is listed under a new optional baseline key `"cleared"`; `update` moves a rule there when its last violation is fixed, so a fixed rule can never be admitted as new again. Baselines without such a rule keep their exact bytes.
- `check --base refs/remotes/origin/main --admit-new-rules` prints, for example, `ratchet base: new rule prefer-const admitted: 1 count(s) in 1 file(s), not in refs/remotes/origin/main's baseline` before `ratchet base ok`; counts of rules the base knows are judged as before.
- `check --base` also fails when the branch's baseline dropped a rule the base knows (with or without the flag), so emptying `cleared` cannot reopen a rule.
- A refusal over a rule the baseline does not know adds one line naming the rule and `--admit-new-rules`; the ESLint message lines from #167 stay as they were.
- `--admit-new-rules` on `check` without `--base`, and together with `--init`, is a usage error (exit 1).

## After merge

none

## Risks and deviations

- Decided without asking: the ticket asked how the baseline records a known rule whose counts are all zero; it is the new `"cleared"` list in schema 1 (not a schema bump, which #116 plans). A trellis bundle promoted before this change rejects a baseline that has `cleared`, so this repo's baseline only gets one after the next promote.
- Added beyond the original ticket text (tightened into the ticket before start): `check --base` fails when a known rule goes missing from the branch's baseline.
- Known limit: a rule that is enabled but never had a violation also counts as new, because the ratchet only sees ESLint messages. That is why #171 passes the flag only when the protected ratchet config changes, so admitting always rides on a PR the owner merges.
- `update --admit-new-rules` exits 1 when no rule is new. #171's `node tools/gate/checks/ratchet.mjs update` must not pass the flag again once the rule is in the baseline, or must treat that refusal as "nothing to admit". #171 must also widen the gate check's result-line pattern in `tools/gate/checks/ratchet.mjs` (today `ratchet ok:` directly followed by `ratchet base ok:`), because the `ratchet base: new rule … admitted` lines sit between the two.

## Untested until merge

none
