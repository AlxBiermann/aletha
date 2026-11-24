# Summary for the owner

- **Summary for the owner.** The owner merges most PRs by hand, so the PR body opens with what he
  needs: `Closes #N`, `## Summary`, `## What you need to do`, `## Changes`,
  `## Risks and deviations`, `## Untested until merge`, and only then the machine sections
  (`## Evidence` and `## Review` each fold their detail into a `<details>` block under a one-line
  count). The agent writes `.trellis/evidence/<N>/summary.md` (skill `work-ticket`, step "Summary
  for the owner"); `lintSummary` in `tools/ticket/summary.mjs` checks its five sections, order,
  sizes, placeholders, HTML comments and closing keywords, and the gate's `evidence` check runs
  it whenever the file exists and requires the file on a ticket branch that the `review` rule
  covers (a non-Markdown change outside `.trellis/evidence/`). `## What you need to do` is never
  the agent's text: `ownerTodos` derives it from `ship`'s plan (files that need a human, the
  ruleset comparison, `autoMerge.enabled`), who opened the PR against `codeOwner` (the author of
  an open PR, else the identity `ship` acts as: the shared login is the owner's own account, so he
  merges through the bypass; the App's bot opens PRs he can approve), the recorded criteria
  changes and the review findings not fixed, and appends the summary's `After merge` steps. A new
  PR gets the to-dos known before the `protected-paths` check and the ruleset are read, and one
  more edit only if the settled plan changes them; an open PR is edited once, after the plan
  settles. The file sits outside `branchHash` and `sourceHash`, so fixing it stales neither the
  review nor the proofs. **Transition:** while the evidence module on origin/main does not name
  `summary.md`, nothing requires it, `ship` refuses one (CI's allowlist would reject it) and
  writes a `## Summary` marked as generated instead.
