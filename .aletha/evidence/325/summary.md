## Summary

The ticket asked for the read-only half of keep-current: a list of the open PRs that you approved and armed yourself, and for every other PR the one reason it is left alone. `node tools/ticket.mjs keep-current --dry-run [<PR>…]` prints that list and changes nothing on GitHub; locally it only runs `git fetch origin` (remote-tracking refs) and touches no working tree, index or branch. #326 adds the update itself on top of it.

## Changes

- New command `node tools/ticket.mjs keep-current --dry-run [<PR>…]`: without numbers every open PR into `main`, oldest first; with numbers those PRs in the given order, each once. Without `--dry-run` it refuses (the update comes with #326).
- A PR qualifies only when it is open and no draft, targets `main`, comes from a ticket branch of this repository, GitHub counts it approved and your own latest review is an approval at its current head, you enabled auto-merge yourself, no unresolved thread blocks it while the ruleset requires resolution, no required check failed, and it does not conflict with `main`. Otherwise its line names the first of these that fails, in this order.
- Logins are compared whole and without case, so `AlxBiermann-bot`, `AlxBiermann[bot]` or auto-merge enabled by `app/AlxBiermann` or by the App never count as you.
- A qualifying PR says whether it is up to date (`would wait for its merge`), behind with its own change untouched by `main` (`would update`, the same trial-merge rule `ship` uses since #263, computed from git objects only), or behind with `main` edits next to its change (`its agent re-ships`).
- It refuses before reading any PR while a `main-red` issue filed by CI is open or when `.trellis/policy.json` names no `codeOwner`; a failed read stops it without printing a partial list.
- The trial merge of `tools/lib/change-key.mjs` now takes any commit as its head (default `HEAD`), so judging another session's PR needs no worktree.
- First real run against this repository, read-only (2026-11-23 16:09 UTC): ten open PRs, of which eight wait for you (#300 to #316), #321 is an agent PR still in flight and #34 is your own non-ticket branch. None qualifies yet, since you have not approved any of them.

      keep-current: acting as trellis-ai-workflow-agent[bot] (GitHub App 5830059)
      keep-current: the tracker (issue labels) is read and written as trellis-ai-workflow-agent[bot]
      PR #34: not a ticket branch (docs/hub-plan)
      PR #300 (#245): no approval by @AlxBiermann at its head 6dc5f78
      PR #304 (#168): no approval by @AlxBiermann at its head d55a15f
      PR #306 (#166): no approval by @AlxBiermann at its head df886cb
      PR #307 (#258): no approval by @AlxBiermann at its head 0c8c601
      PR #308 (#281): no approval by @AlxBiermann at its head d1b62d3
      PR #313 (#171): no approval by @AlxBiermann at its head 3313d59
      PR #315 (#268): no approval by @AlxBiermann at its head 8811d99
      PR #316 (#303): no approval by @AlxBiermann at its head 9681cb0
      PR #321 (#299): no approval by @AlxBiermann at its head e642173
      keep-current: 0 of 10 PRs qualify

## After merge

none

## Risks and deviations

- Tightened before start: the unresolved-thread rule (from the live ruleset, which requires resolution today), the three verdicts of a qualifying PR with the trial merge, the exact login comparison, and `tools/lib/change-key.mjs` added to the Scope for the optional head.
- The approval check trusts the review's `commit_id` together with GitHub's `reviewDecision`: GitHub moves an approval it keeps to the new head (measured again on #211: your approval's `commit_id` is its update merge commit), so an approval left at an older commit never qualifies.
- GitHub computes `mergeStateStatus` on demand and answers `UNKNOWN` at first; the command reads it again up to four times, 2 s apart, and refuses if it stays unknown.
- Without `--dry-run` the command exits 1 with a refusal that names the usage line, not with the general usage text: `tools/ticket.mjs` only registers it.
- The missing-`codeOwner` refusal splits the ticket's text into cause (`keep-current acts only on the code owner's approvals, and .trellis/policy.json names no codeOwner`) and next step (`set codeOwner in .trellis/policy.json`), the form every ticket refusal has.
- The identity line says the tracker "is read and written": that is the shared wording of every ticket command; this one writes nothing.
- No proof runs the test suite: P6 is captured as `pnpm gate --phase static`, as the ticket names it.

## Untested until merge

none
