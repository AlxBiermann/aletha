# Summary for the owner

- **Summary for the owner.** The owner merges most PRs by hand, so the PR body opens with what he
  needs: `Closes #N`, `## Summary`, `## What you need to do`, `## Changes`,
  `## Risks and deviations`, `## Untested until merge`, and only then the machine sections
  (`## Evidence` and `## Review` each fold their detail into a `<details>` block under a one-line
  count). The agent writes `.aletha/evidence/<N>/summary.md` (skill `work-ticket`, step "Summary
  for the owner"); `lintSummary` in `tools/ticket/summary.mjs` checks its five sections, order,
  sizes, placeholders, HTML comments, closing keywords, and code fences and nested headings as
  GitHub renders them (#151: a fence opens at 0–3 spaces, or 0–3 beyond its bullet's text, and
  closes at the opener's indentation), and the gate's `evidence` check runs
  it whenever the file exists and requires the file on a ticket branch that the `review` rule
  covers (a non-Markdown change outside `.aletha/evidence/`). `## What you need to do` is never
  the agent's text: `ownerTodos` derives it from `ship`'s plan (files that need a human, the
  ruleset comparison, `autoMerge.enabled`), who opened the PR against `codeOwner` (the author of
  an open PR, else the identity `ship` acts as: the shared login is the owner's own account, so he
  merges through the bypass; the App's bot opens PRs he can approve; `codeOwnerMerge` decides, and
  `ship`'s `waiting for:` line names the same path; both also give his command for it, in `ship`'s
  output as `  run: gh pr …` (`ownerCommand`, #605)), the recorded criteria changes and the review
  findings not fixed, and appends the summary's `After merge` steps. A new
  PR gets the to-dos known before the `protected-paths` check and the ruleset are read, and one
  more edit only if they change once the plan settles and the PR has a number (the owner's command
  names it); an open PR is edited once, after the plan settles. Such an edit starts no CI job
  (#96). Title and body become the squash commit's message, so `upsertPr` writes GitHub's skip
  instructions (such as `[skip ci]`), which would leave `main` without a CI run, with a hyphen
  (`tools/ticket/skip-ci.mjs`, #1251), and `ship` refuses to push a HEAD commit whose message
  holds one. The file sits outside the change key and `sourceHash`, so fixing it stales neither the
  review nor the proofs. On a diff that changes only Markdown the file is optional; without it
  `ship` writes a `## Summary` marked as generated.
