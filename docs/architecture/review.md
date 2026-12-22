# Independent review

## Product rule

Commit the change, then note `git rev-parse HEAD` and `aletha review hash`. The hash covers the
work tree, including uncommitted changes and untracked files, against the merge base with the
policy's `base`. It is the same key a proof stores as `changeHash`. Evidence and Delos receipts
do not count. A local tracker kept in the work tree also excludes its own numbered task JSON
records so that marking the task Done or saving a pull request URL does not invalidate the review
or proofs. Task bodies still count. An empty change has nothing to review (`hash` exits 1).

`aletha review check` passes off a task branch or if no keyed file except Markdown (`.md`)
changed. Otherwise it requires `.aletha/evidence/<N>/review.json` in the state root: the local
folder in local mode, the work tree for tracked files. The record must parse for this task,
resolve every blocker and major finding and have the current key in `changedHash`. Follow
`review-task` to get an independent verdict and findings. If stale, send the reviewer the diff
since the reviewed commit before recording another hash.

New local gates put `{ "id": "review", "use": "aletha/review" }` after evidence. This static
check runs `review check` with the judge's branch prefix and base, requiring exit 0 and a line
starting `review ok: `. `aletha task done` runs the gate before marking the task Done.
`aletha task pr` checks an existing record before pushing and shows its verdict, findings and
resolutions after the evidence. Keep secrets out of both.

## This repository

- **Independent review.** On a ticket branch that changes a keyed file not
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
  of a shared file does not. This repository still uses `tools/review.mjs` for its own record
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
- **The brief and its two passes (#1094).** `node tools/review.mjs brief --ticket <file>`
  (`tools/lib/review-brief.mjs`) prints what the reviewer gets, so nobody composes it by hand. The
  diff is the committed branch's; `summary.md` and `review.json` come from the work tree, since both
  change without a new key. It writes nothing and calls no GitHub command: the ticket text comes as
  a file. Policy and checklist come from the tip of `refs/remotes/origin/main`, never from the
  branch, so a branch cannot loosen its own review; a missing base, an unusable policy or
  uncommitted changes are errors, never an ordinary review. A change that `humanMergeFiles` says
  needs a human merge (both sides of a rename), or `--escalate`, gets two passes: first the ticket,
  the diff and the checklist without its section on the summary; then, with
  `--assessment <file>`, everything, including `summary.md`, earlier findings with their
  resolutions and the first assessment. An author's conclusion read first steers what a reviewer
  looks for; that is why the first brief only says that something is withheld. The assessment is
  JSON (`schema`, `changedHash`, `findings`) and must name the current change key: a further change
  between the two passes starts the first one again. Its findings go into the final record by hand, where
  the unchanged validator asks for a resolution of each `major` and `blocker`. Other changes keep
  one pass and Markdown-only ones none. The diff is
  printed with `--text`, so neither a `.gitattributes` of the branch nor a NUL byte can take a file
  out of it; control and invisible characters are spelled out (`<U+0000>`), and files with bytes
  that are not text are also named, to be opened in the repository. **Limit:** the helper controls what it prints, not what a
  reviewer opens; it is itself code of the branch, so a branch that changes it is reviewed with the
  main checkout's copy (`--root <worktree>`), and `tools/**` needs a human merge.
- **Where the fresh passes end (#1257).** `review.json` lists its `rounds`, oldest first: `kind`
  (`one-pass`, `two-pass`, `delta`), `commit` and `changedHash` of each. Both validators of the
  record accept the list and accept a record without it. After a two-pass review, `brief`
  (`tools/lib/review-rounds.mjs`) asks for a fresh independent pass again only when the change since
  that review touches a path in `review.freshPassPaths` or is larger than `review.freshPassLines`,
  both read from `origin/main`'s policy, never from the branch's. Otherwise it prints a delta round
  for the same reviewer: the files whose own change (their entry in the change key) moved since the
  last round, with everything else a full pass shows. The bound counts from the last two-pass
  review, not from the last round, so small rounds add up to a fresh pass. What keeps it from being
  decided asks for a fresh pass: no bound in the policy, no two-pass round, a commit that is not in
  the branch, or one whose change key is not the recorded one. A malformed bound is an error.
  `--escalate` still only raises. The numbers are this repository's own judgment after #1226, where
  a second whole review found only fixes of a few lines outside the workflow and the gate.
  **Limit:** as with the rest of the record, that a two-pass round really took place rests on the
  author; the lines a merge of `main` brought into a moved file count too, which only errs towards
  a fresh pass. The product reads the record (`correct collect`, hotspots) with its own validator;
  the bundle in `tools/vendor/` knows `rounds` since the promote of #1268
  (`tools/lib/bundle-contract.test.mjs`).
- **Test delta (#1093, G-5).** `node tools/review.mjs test-delta` (`tools/lib/test-delta.mjs`)
  compares the Vitest files (`.test.ts`, `.test.mjs`) of the merge base with those of `HEAD` and
  names deleted files, removed cases and cases with fewer direct `expect` and `assert` calls, each
  once at its old place. It parses git blobs with TypeScript and runs none of them. Cases are
  paired by place, then by unchanged code wherever it moved, then by a title that is left once on
  both sides; the last is a guess and printed as a note, as are shorter `.each` tables (literal, or in a variable of the same file) and
  assertions lost outside any case. Advice only: it exits 0 with and without signals, and only when
  nothing could be compared (no merge base, a syntax error, a file that is no text) nonzero. No
  gate reads it; the checklist asks the reviewer for the replacement or the reason. **Limit:** it
  counts assertions. A weaker matcher, a changed helper, an imported or computed table and a file moved to
  where `vitest.config.ts` does not include it pass unseen; the report's last line says so.
  `no-flake-workarounds` covers skips and retries.
- **Optional audit advice (#1113, H-3, K-3).** `brief --audit <file>` takes what
  `aletha evidence audit` ([evidence.md](evidence.md)) printed under a context line of
  `brief --audit-context`: ticket, commit, change key and the blob ids of the committed record and
  transcripts. The file is used only when that line is exactly the current one and every committed
  proof has exactly one well-formed line; otherwise the brief is the one without advice and stderr
  gives a fixed reason. The commit and blob ids are there because the change key leaves evidence
  out. A probability must fit its word after rounding (`supported p=0.70` is possible,
  `supported p=0.10` is not); the word is shown, never derived again from the number. Advice shows
  in an ordinary review and in the reconciliation, never in the independent pass, and changes no
  check, verdict, finding or resolution. The brief contacts no provider and runs no audit; this
  repository names no decision model, so there is nothing to supply today.
