# Independent review

- **Independent review.** On a ticket branch that changes a file outside `.trellis/evidence/` not
  ending in `.md`, the check `review` requires `.trellis/evidence/<N>/review.json`: a second agent
  (skill `review-pr`) reviewed the diff with `references/checklist.md`, and the author recorded its
  verdict and findings and resolved every `blocker` and `major` one (`fixed`, `ticket:#<n>` or
  `wontfix: <reason>`). `changedHash` is `branchHash` (`tools/lib/source-hash.mjs`), the value a
  proof run records as `changeHash`: only the branch's own changed files (sha256 over
  `path\0blob-oid\n`, `deleted` for removed files), so a later edit to them, or a merge of `main`
  that changed one of them, makes the review and the proofs stale, while a merge of `main` that
  touched other files does not. `tools/review.mjs` is the one implementation of the record
  (`hash`, `check`, validation, PR-body section). **Limit:** the check proves that
  a review took place on the current diff and that its findings were answered; it cannot prove
  that the review was good, that the reviewer was really a different agent, or that the author
  copied every finding. Those rest on the skill and the human reading the PR's `## Review` section.
