# Independent review

- **Independent review.** On a ticket branch that changes a file outside `.aletha/evidence/` not
  ending in `.md`, the check `review` requires `.aletha/evidence/<N>/review.json`: a second agent
  (skill `review-pr`) reviewed the diff with `references/checklist.md` (protected since #344, so a
  PR cannot change the rules of its own review without the owner; a branch that changes the
  checklist and needs a review is reviewed with `origin/main`'s copy), and the author recorded its
  verdict and findings and resolved every `blocker` and `major` one (`fixed`, `ticket:#<n>` or
  `wontfix: <reason>`).
  `changedHash` is the change key (`changeKey` in `tools/lib/change-key.mjs`, #263), the value a
  proof run records as `changeHash`: the branch's own hunks with 3 lines of context, so a later
  edit to them, or a merge of `main` that changes a line inside or within 3 lines of one, makes
  the review and the proofs stale, while a merge of `main` that changes other files or other parts
  of a shared file does not. `tools/review.mjs` is the one implementation of the record
  (`hash`, `check`, validation, PR-body section). The gate row is
  `node "$ALETHA_GATE_JUDGE/tools/review.mjs" check --root "$ALETHA_GATE_ROOT"` (#395; before,
  Stage 0's `run.mjs --row review`): the judge's script and branch prefix (its
  `.aletha/policy.json`), the judged tree's branch (`GITHUB_HEAD_REF` in Actions), record and
  change key against the judged tree's `refs/remotes/origin/main`; off a ticket branch or with
  only Markdown changed it prints the reason and passes. `check` without `--root` (agents by
  hand) and `ship` work as before. **Limit:** the check proves that
  a review took place on the current diff and that its findings were answered; it cannot prove
  that the review was good, that the reviewer was really a different agent, or that the author
  copied every finding. Those rest on the skill and the human reading the PR's `## Review` section.
