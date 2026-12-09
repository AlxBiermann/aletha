# Protected paths

- **Protected paths.** The `protected-paths` workflow runs on `pull_request_target` and checks out
  the base branch only. It reads the PR's file list from the API and matches it against
  `protectedPaths` in `.aletha/policy.json`; PR code is never executed. Matching ignores case,
  because a case-insensitive checkout maps `Tools/x` onto `tools/x`. Patterns support only `*`,
  `?` and `**`; both policy validators reject an empty list and `{`, `}`, `[`, `]`, `!`. The
  product command `aletha gate protected-paths` (`cli/src/gate`, matcher `core/src/policy-paths.ts`)
  gives the same verdicts and output as Stage 0's `tools/gate/checks/protected-paths.mjs`; the
  shared cases in `fixtures/protected-paths/cases.json` pin both. The CLI is promoted
  (`tools/vendor/aletha.mjs`, #92), but the workflow keeps running Stage 0 until this repo's gate
  and workflows run the bundle (#25).
  - **Code-owner model (product #124, Stage 0 and this repo's policy #128).** The optional policy
    pair `codeOwner` (a GitHub login) and `agentPaths` (an allowlist of globs) turns the protected
    list into a fail-closed one: a PR needs a human unless every file it touches is listed.
    `humanMergeFiles` (`core/src/policy-paths.ts`, Stage 0 in `tools/gate/checks/protected-paths.mjs`)
    adds, to the protected hits, every file that matches no `agentPaths` pattern, as
    `<file> ← (outside agentPaths)`; without the pair it equals `protectedFiles`. `agentPaths`
    match case-sensitively and anchored, `protectedPaths` ignore case: both fail closed. A
    protected pattern must catch `Tools/x`, which a case-insensitive checkout writes into
    `tools/`; an allowlist entry must not admit `Packages/x`, which CODEOWNERS (case sensitive)
    still assigns to the owner, so the gate verdict is never looser than the file. A case variant
    of a protected file inside the allowlist is unowned in CODEOWNERS but still needs a human
    merge here. `renderCodeowners` (`core/src/codeowners.ts`) writes the matching CODEOWNERS text:
    `* @<codeOwner>`, then each agent path unowned, then each protected pattern owned again (the
    last matching line wins); a pattern starting with `**/` is kept, any other is anchored with
    `/`, and whitespace, control characters, `#`, `\` and a trailing `/` are refused.
    `aletha gate codeowners` prints it or checks a file against it (`--check`).
    `fixtures/protected-paths/agent-paths.json`, `fixtures/codeowners/` and the code-owner cases
    under `fixtures/policy/cases/` are the shared cases for both implementations; the product tests
    also compare Stage 0's `humanMergeFiles` and renderer with the product's on the repo policy,
    and run both `protected-paths` commands byte for byte on the shared lists with it.
  - **This repo's lists (#128).** `agentPaths`: `packages/**`, `fixtures/**`, `docs/**`,
    `.agents/skills/*/features/**`, `.agents/skills/*/references/**`, `.aletha/evidence/**`,
    `.aletha/corrections.jsonl`, `.aletha/baseline.json`, `README.md`; `protectedPaths` gained
    `**/CODEOWNERS` (GitHub also reads `docs/CODEOWNERS` and a root one), `docs/prd.md` (the
    owner's spec) and `**/AGENTS.md` (nested instructions harnesses read). Evidence: every path
    the first 40 squash commits on `main` changed outside the old `protectedPaths` falls into
    these classes, except the bootstrap's `.gitignore` and `docs/prd.md` and #124's renderer
    fixture `fixtures/codeowners/CODEOWNERS` (all in PRs a human merged anyway); both PRs that
    auto-merged (#33, #115) still would. `.aletha/baseline.json` can be listed because
    `gate:ratchet` (required, judged by `main`'s code) refuses any count above `origin/main`'s, so
    an agent alone can only lower it. Newly with a human: `.gitignore` and every other unlisted
    root file, new top-level directories, other `.aletha/` files, skill files outside
    `features/` and `references/`, every case variant of an agent path, and, through the new
    protected patterns, `docs/prd.md`, any `CODEOWNERS` (also the renderer fixture
    `fixtures/codeowners/CODEOWNERS`) and any nested `AGENTS.md` (`**/AGENTS.md` replaced the
    root-only `AGENTS.md`, as `**/CLAUDE.md` already did for Claude Code's file). `protectedPaths`
    also names `.aletha/gate.json` (#245), the gate config: outside `agentPaths` it needs a human
    anyway, but listed by name it stays protected if the allowlist ever grows. `docs/site/**`
    (#603), the public website inside `docs/**`, is protected because `pages.yml` publishes every
    change to it on merge: a human reads what goes public.
    `fixtures/protected-paths/agent-paths-policy.json` mirrors both lists, and a Stage 0 test
    holds the repo policy to it, so the shared cases pin this repo's verdicts too. Since #344
    `protectedPaths` also names `.agents/skills/review-pr/references/**`, the reviewer's checklist:
    it lies inside `.agents/skills/*/references/**`, and a protected name inside `agentPaths`
    wins, so it needs the owner while every other skill's `references/**` stays an agent path.
    CODEOWNERS renders the owned line after the unowned `/.agents/skills/*/references/**`, so
    GitHub's last-match rule gives the same answer. A case variant (`.agents/skills/Review-pr/…`)
    needs a human under the policy (protected patterns ignore case) but is unowned in CODEOWNERS
    (case sensitive): `gate:codeowners` refuses a tree that holds such a file (#141,
    [Code-owner enforcement](code-owner-enforcement.md)).
  - **Driver files (#154).** `agentPaths` also lists `.agents/skills/verify-aletha/drivers/*.mjs`,
    one driver per feature of the `verify-aletha` skill, which the protected runner
    `scripts/drive.mjs` loads by name (contract in the skill's `SKILL.md`, "Drive"). Only that:
    a nested file, another extension, another skill's `drivers/` and a case variant stay with the
    owner, and so does the runner with its shared helpers (`**/scripts/**`). So a ticket that adds a
    CLI command (driver, feature map, fixtures, code under `packages/`) merges without a human,
    provided a trusted author wrote it (see "Ticket author").
    A driver is PR code like a test file under `packages/` and adds no new exposure: the judging
    `gate` job (static phase) reads `.agents/**` only as data (`format`, `lint`, `skills`,
    `feature-map`, `map-drift`) and never executes `drive.mjs` or a driver; drivers run only in
    proof commands, locally under `evidence.mjs` (tokens stripped) and in `gate-exec`'s
    `evidence.mjs rerun --check` (no token, read-only contents), which decides nothing about
    protection ([Still exposed](base-judges-pr.md)). There a driver can run any code, print `drive <f>: ok` or assert
    less than its claim, as a test can; the reviewer checks its cases against the feature map. The
    runner owns what proofs match on: name and file checks before import, the contract check, the
    `ok` line only after `drive()` resolved, the exit code, and the removal of temp dirs.
    `.agents/**` stays outside the ratchet's files.
  - **Ticket author (#742).** Paths are not the only reason: `ship` sends the PR of a ticket
    whose author is not trusted to a human whatever it touches, ending with
    `awaiting human merge`. Trusted is the set `next` and `start` use since #735 (`trustedAuthor`
    over `overlapAuthors`: `codeOwner` and the identity `ship` acts as, the App's `<slug>[bot]`
    with the bot flag, or the ambient login under the shared identity). Without it an agent
    steered by a stranger's ticket text could change `packages/` (the published product) with only
    the second agent's review in between, which reads the same text. `shipPlan` puts
    `#<N> was written by @<login>, not by the code owner: a human merges` first among its reasons,
    before the protected hits, and the PR's to-dos name it (in the merge to-do without hits, as its
    own to-do before the files with them). This backs up #735 for a ticket started before it or by
    hand; a ticket the owner or the App wrote ships as before. Both `ship` and CI enforce the
    rule, CI for a PR that names its ticket: since #789 CI's `protected-paths` job withholds its
    approval from a PR whose closing keyword, ticket branch or linked issue names a stranger's
    ticket (see "Ticket author in CI" in `code-owner-enforcement.md`), so it needs an approval from
    someone with write access even when it touches no protected file and anything else enables
    auto-merge on it. A PR that names no ticket is approved as before; `ship` always names it.
  - **Where the rule runs.** CI's `protected-paths` job (base branch's Stage 0 and policy, so a PR
    that changes the lists is judged by the old ones), `ship` (`shipProtectedHits`: the union of
    `origin/main`'s and the branch's `protectedPaths` first, then `(outside agentPaths)` for a file
    outside the allowlist of either policy that has one, so a branch can narrow but never widen it
    for its own files), and the gate check `codeowners` (phase `static`), which requires
    `.github/CODEOWNERS` to equal the rendering of the judged tree's policy and names the first
    differing line; `node tools/gate/checks/codeowners.mjs --write` regenerates it. Until #593
    that check rendered with the Stage 0 copy of `renderCodeowners` in
    `tools/gate/checks/codeowners.mjs`; since then the row is the built-in `aletha/codeowners`
    (`aletha gate codeowners --check` of the judge's vendored bundle, which reads the judged tree
    as data and loads none of its code), and the Stage 0 copy stays only behind `--write`. The
    shared fixtures hold both renderers to the same bytes. GitHub reads CODEOWNERS from the PR's base
    branch, so a PR cannot exempt itself by editing it. The file decides merges through the `main`
    ruleset's code-owner review ([Code-owner enforcement](code-owner-enforcement.md)).
