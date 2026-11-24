# Evidence in CI and frozen proof criteria

- **CI fails closed.** A CI step that runs a check also asserts the check's result line, so a
  check that exits 0 without doing anything (an old Node without `import.meta.main`, a stubbed
  script) turns the step red: the gate steps of `gate` and `gate-exec` require `gate: GREEN` as
  their last line. The `protected-paths` job requires one of two result lines: the line
  `no protected paths touched (<n> files checked)` with `<n>` equal to the listed paths, or
  `protected paths touched; …`. The evidence re-run and coverage steps below still trust the exit
  code alone until #61. CI installs with `--ignore-scripts`, so no lifecycle script from an
  unprotected `package.json` runs.
- **Evidence re-runs in CI.** Both jobs check out the PR head commit, not the merge ref.
  `gate-exec` runs `node tools/evidence.mjs rerun --check` (exit code and output, no hash);
  `gate` runs `ticket.mjs coverage --root pr` from the base's tools. **When a proof is current.**
  Each run records `changeHash` and the review record `changedHash`, both a key of the branch's
  own change (`branchKeys` in `tools/lib/change-key.mjs`, #263), and the `evidence` and `review`
  checks compare only that. The **change key** covers every file the branch changes against its
  merge base with origin/main (committed or not, untracked included, evidence folder excluded):
  a text file by the hunks of a blob-to-blob `git diff` of the merge base's version against the
  current one (the working-tree side written to the object database first, so it is what is on
  disk, whatever the index says) with 3 lines of context (`CONTEXT_LINES`), each hunk header
  reduced to `@@` and the number of the place in the merge base's version that holds the hunk's
  old lines (so moving an edit to another place with the same lines around it changes the key),
  every other line verbatim (whitespace included), plus its mode on both sides; an added file by
  its whole content, a deleted one by the merge base's version, a binary file (a NUL byte or a
  byte sequence that is not UTF-8 on either side, which a UTF-8 reader could not tell apart), a
  symlink or a type change by both sides whole. A blob-to-blob diff has no path, so no
  attribute shapes it; every diff option config could change is pinned (`DIFF_OPTIONS`), the
  user's and the system's attributes files are off, and `GIT_DIFF_OPTS` and `GIT_EXTERNAL_DIFF`
  are removed. Only the repo's own `.gitattributes` and a clone's `.git/info/attributes` still
  shape the blobs (line endings, filters), as they do for every commit; a difference there between
  a laptop and CI can only make a record stale, never current. Locally, before a merge of `main`,
  the base is the old fork point; in CI, after it, the merged `main` commit. Both diffs show the
  branch's hunks; they differ when `main` changed a line inside or within 3 lines of one, and
  rarely also further away (a deletion between two hunks that joins them, a new copy of a hunk's
  old lines above it), and are equal otherwise. So a run or a review goes stale on an edit on the
  branch, a change in the set of its files, a merge of `main` that changes a line inside or within
  3 lines of a hunk, a conflict resolved by hand, or a `main` change to a file the branch deletes,
  a binary file or a symlink. It stays current when `main` moves anywhere else, in other files or
  in other parts of the same file, merged cleanly or not merged yet, so "Update branch" keeps the
  gate green. Three lines are
  what a reviewer is handed (`git diff origin/main...HEAD`, GitHub's PR view): a `main` edit inside
  what the reviewer read asks for a new round, one outside it does not. On 2026-11-22 and 23,
  merges of `main` into ticket branches touched a file the branch also changed 28 times, and each
  made proofs and review stale; under the change key 22 stay current, and the 6 that do not are the
  3 conflicts and 3 edits within 3 lines (the "collisions" tests in
  `tools/lib/change-key.test.mjs` rebuild three of them).
  **What that gives up:** a proof or a review is not repeated when `main` changes another part of
  a file the PR changes, exactly as it is not repeated when `main` changes another file (#155). A
  proof that passed against an older `main` is not re-run by the `evidence` check when `main`
  changes something it depends on away from the branch's hunks, and no reviewer reads the merged
  file again. What still catches a bad combination: `gate-exec` re-runs every proof on the PR head,
  and the ruleset requires the branch to be up to date, so that head contains `main`'s tip and is
  the tree the squash merge produces; the push run on `main` runs only the static gate (#357), and
  a red run there opens a `main-red` issue; a conflict or an edit within 3 lines of a hunk still
  asks for a re-review. A bypass merge does not enforce "up to date": after one the owner runs
  `gh workflow run gate --ref main`, the tests and workflow lint on the merged tree.
  `sourceHash` (the whole tree) is still written and format-checked but
  compared by no Stage 0 check; `packages/core/src/evidence.ts` requires it and accepts an
  optional `changeHash`, which the product keeps as read (#192). `rerun` keeps a run
  byte-identical while its `changeHash` is current and the key a new record gets, its exit code
  and its `--expect-output` verdict match, and rewrites a run without `changeHash` once.
  **Transition (#263):** `gate` judges with `main`'s tools and `review.json` refuses unknown keys,
  so a record holds one key in its existing field. A recorded key is current when it equals the
  change key or the content key of #155 (`branchHash` in `tools/lib/source-hash.mjs`: path and
  blob id of every file the branch changes) computed now. New records (`evidence.mjs run` and
  `rerun`, `node tools/review.mjs hash`) get the change key once origin/main has
  `tools/lib/change-key.mjs`, the content key before, so #263's own PR met the judge it replaces;
  `rerun` rewrites a content-key run once the judge knows the change key. A PR open when #263
  merged keeps its content-key records current until one of its files changes, as before; its
  next `ship` merges `main`, `rerun` writes the change key, and a stale review needs one re-review
  round, recorded with the change key. #269 drops the content key once no open PR holds one.
  **Transition (#155):** a PR is judged by the base's tools, so the PR that introduced
  `changeHash` was judged by `sourceHash` and refreshed its evidence (`rerun --refresh`) right
  before its last `ship`; merged tickets' bundles are never judged again (the check reads only the
  bundle of the branch's issue). A branch started earlier fails the `evidence` check, locally and
  in CI once its next push is judged by the new tools, until its next `ship`, which merges `main`
  and rewrites every run without `changeHash`. Every proof command, local or
  in CI, runs in one normalised environment (`proofEnv` in `tools/evidence.mjs`): the caller's
  environment plus `NO_COLOR=1`, `FORCE_COLOR=0`, `CI=1`, `TRELLIS_EVIDENCE_RUN=1` and
  `TRELLIS_APP_CONFIG=/dev/null/trellis-agent-app.json` (a path that cannot exist, so no proof
  mints an App token, not even from the default config under `HOME`), minus `GH_TOKEN`,
  `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN` and `GITHUB_ENTERPRISE_TOKEN`; the CI checkout
  keeps no credentials (`persist-credentials: false`) and the re-run step gets no token. A run
  passes when its exit code matches and, if it has `expectOutput`, the regex matches its transcript
  without ANSI codes. The bundle layout and its validation live only in
  `tools/lib/evidence-bundle.mjs`; the evidence tool, the gate check and `ticket.mjs coverage` all
  read bundles through it. `GITHUB_HEAD_REF` names the branch only when `GITHUB_ACTIONS=true`.
- **Frozen proof criteria.** The agent that must meet the criteria may not change them silently.
  `ticket.mjs start` writes `.trellis/evidence/<N>/criteria.json` (`schema`, `issue`, `criteria`:
  the `## Proof criteria` section with LF endings, trailing spaces trimmed and boxes unticked;
  `hash`: its sha256; `frozenAt`; `changes`) and commits it; it never overwrites one. `coverage`
  (local, in `ship`, and in `gate` with the base's tools) refuses unless the live issue hashes to
  `hash` or to the last change; `ship --criteria-changed "<reason>"` appends
  `{ at, hash, reason }`, and the PR body's `## Proof criteria` section shows the frozen hash, each
  reason, and the lines removed and added since the freeze. The gate's `evidence` check validates
  the file. **Limit:** the agent can still rewrite the file by hand in a commit; the aim is that
  a change is visible in the PR, not that it is impossible. **Transition:** while the evidence
  module on origin/main does not name `criteria.json` (its allowlist would reject the file), `start`
  freezes nothing and `coverage` accepts a missing file; a branch started before then freezes on
  its next `start`.
