# Catch-up and keep-current

- **Catch-up (#157).** Only on the auto-merge path (native mode, armed by this `ship`). When
  the merge wait sees `mergeStateStatus: BEHIND` (another PR merged first and the strict
  ruleset keeps this one unmerged), `ship` fetches and compares offline the files
  `origin/main` changed since the merge base with `branchFiles` (`tools/lib/source-hash.mjs`).
  A file in common is checked with a trial merge (#263, `mergeKeepsKey` in
  `tools/lib/change-key.mjs`): `git merge-tree --write-tree HEAD origin/main` (git 2.38 or
  later; it writes objects only, never the working tree, the index or a ref) must be clean,
  the change key of its tree against `origin/main` must equal that of `HEAD` against its merge
  base, and every record (each run's `changeHash`, the review's `changedHash`) must hold that
  change key (a content-key record would go stale); then `ship` prints
  `ship: main changed <files> away from this branch's hunks; proofs and review stay current`.
  None in common, or a kept key: it calls
  `PUT repos/<repo>/pulls/<n>/update-branch` with `expected_head_sha` set to the head whose
  checks it watched, waits up to 2 min for GitHub's new head, fast-forwards the local branch to
  it, runs `node tools/gate/launch.mjs --only evidence,proof-rules,review` there (`localChecks` of
  `tools/ticket/commands/ship-merge.mjs`), waits for the checks of the
  new head, and goes on waiting for the merge with a fresh merge clock, printing
  `ship: main moved; updated PR #<n> to <sha7> (<k>/3)`. Auto-merge stays armed (GitHub
  disables it only when someone without write access pushes). The update is a push by the
  identity `ship` acts as (the App under `identity.agent: "app"`), so `gate`, `gate-exec`,
  `workflow-lint` and `protected-paths` (`synchronize`) run again; the merge leaves the PR's
  diff unchanged, so the approval carries over to the new head (#271, #311), and the
  `protected-paths` run judges the new head and adds no second approval. A file in common
  whose merge does not keep the key (a conflict, an edit inside or within 3 lines of a hunk, a
  content-key record): `ship` cancels auto-merge, merges `origin/main` locally (a conflict is
  aborted and named), re-runs and commits the proofs, runs the same two checks and stops
  without pushing,
  naming the files and, when `review` is red, the re-review round. After an update the local
  re-check alone decides: green keeps waiting; red (`main` moved again next to a hunk between
  the fetch and GitHub's merge, GitHub's merge tree differs from the trial merge's, or
  `main`'s change of a judging tool turned `evidence` or `review` red) stops, disarmed. A
  refused call stops with GitHub's line: `HTTP 422` "expected head sha" means someone pushed
  to the branch, `HTTP 403` a
  missing permission (until it is granted the owner clicks "Update branch"). While GitHub
  still reports the PR behind although `main` is already in its head, `ship` waits, within
  the merge deadline. The other way round (#1119): when a first-parent commit of `main` since the
  merge base has the exact tree of the watched head while GitHub shows the PR open and `BEHIND` or
  `DIRTY`, GitHub most likely merged it and has not recorded that. `ship` then only waits for
  `MERGED` on the clock already running, changes nothing, and at the deadline exits 1 with
  auto-merge armed and the operator sent to GitHub before any other ship. At most
  `CATCH_UP_LIMIT` (3) updates per `ship`; each head keeps the
  usual deadlines (10 min for checks to start, 15 to finish, 15 from green to merge). At the
  limit `ship` exits 1 and leaves auto-merge armed and the ticket In review: the PR can merge
  only after a later push makes it up to date, which re-runs every required check, `evidence`
  and `review` included. Every other refusal disarms as before, except a read that failed
  until its deadline (below). `DIRTY` (but for that identical tree), `poll` mode and the
  human path are unchanged; the human path returns after the checks, so the owner clicks
  "Update branch" on his PRs. A later `ship` first fast-forwards to (or merges)
  `origin/<branch>` when GitHub changed it (`syncBranch`), so it never pushes the old head or
  merges `main` twice. A failed read is no failed check (#190): after every
  `gh pr checks --watch` call `ship` reads the check list (`--required` on the human path), and
  only a failed check there refuses and disarms. A watch or list call that failed without one,
  and a failed `gh pr view` (head wait, new-head wait, merge wait) or `gh api …/check-runs`
  (`protected-paths` wait), is repeated after 15 s within that wait's deadline, printing
  `ship: gh pr checks failed without a failed check (<error>); watching again` or
  `ship: gh pr view failed (<error>); reading PR #<n> again`; at the deadline `ship` exits 1
  with `could not read … within <limit>: …` and leaves the PR as it is (auto-merge armed when
  it armed it, ticket In review). The check waits are in `tools/ticket/checks.mjs`, the merge
  loop is `shipWait` in `tools/ticket/catch-up.mjs`, their decisions are in
  `tools/ticket/wait.mjs`. The call needs
  `Pull requests: Read and write`
  ([App permissions](https://docs.github.com/en/rest/authentication/permissions-required-for-github-apps))
  and write access to the head repository's contents
  ([REST](https://docs.github.com/en/rest/pulls/pulls#update-a-pull-request-branch)); whether
  a merge that brings in a workflow change also needs `Workflows` is undocumented (the App
  has it since 2026-11-21). Several armed PRs: each merge leaves the others behind, each
  `ship` updates its own PR and CI runs again, so they merge one after another; with three
  armed at once the second needs one update and the third up to two.
- **Keep-current (#326).** The same catch-up for PRs that wait for the owner, whose `ship`
  returned after the checks. Who runs it: the orchestrator session, acting as the App, on the
  owner's word, in the background:
  `node tools/ticket.mjs keep-current [<PR>…]` (`--dry-run` only judges, #325). It works the
  PRs one at a time (oldest open PR first, or the given list), so no two updates are in flight
  (the up-to-date rule would waste the CI of all but one). For each PR it polls every 10 s
  (`tools/ticket/keep-current-run.mjs`): before every update it reads the selection of #325
  again (`qualify`: the code owner's approval at the head, auto-merge armed by him, threads,
  checks, no conflict, and the #263 trial merge from git objects), and a trusted `main-red`
  issue stops the run. A PR the selection leaves alone is skipped with its reason (without a
  list, one left alone at its first read is listed `left alone` and does not count toward the
  exit code); a behind PR where `main` changed lines next to its change (`agent`) is never
  updated, since its gate would turn red, and is skipped for its agent's re-ship; a qualifying
  behind PR gets
  `PUT repos/<repo>/pulls/<n>/update-branch` with `expected_head_sha`, at most 3 times. Then it
  waits for the new head's required checks (pending and `cancelled` checks are waited for, a
  failed one skips the PR) and for the owner's auto-merge; behind again goes back to the
  selection. What it can do: that one call, on a PR that qualified at that moment, plus
  `git fetch origin` and the trial merge. What it cannot do: approve, arm, merge, cancel
  auto-merge, push, label, comment, or edit a PR, an issue or the tracker; `ship` and `start`
  still cancel the owner's auto-merge when an agent re-ships (#42, #264), this command never
  does. Measured on 2026-11-23 with a shell prototype that updated as the owner (13 owner PRs
  merged through it): every update kept the owner's approval and armed auto-merge; GitHub reads
  `UNKNOWN` for up to a minute after a merge, then `BEHIND`; a PR can fall behind again while
  its checks run (#307: two updates); the old head's runs show `cancelled` right after an
  update; a conflicting PR (#306, #308) was skipped; one round takes 5 to 7 minutes of CI.
  Unmeasured: whether an update by the App keeps a code owner's approval and his arming (#271
  and #311 kept a `github-actions[bot]` approval). So after each of its updates it reads the PR
  again and stops the whole run when the approval or the arming is gone
  (`GitHub dismissed @<codeOwner>'s approval on PR #<n> after an update by <identity>; …: approve PR #<n> again`):
  once the new head's checks are green or red, or before the next update, but no earlier than
  2 min after the update (GitHub moves the approval to the new head on its own time), and in
  any case before the PR ends unmerged; a read that fails there is repeated, and at the end of
  a PR it stops the run.
  A `403` on the update stops the run too (a missing permission fails every PR); a `422`
  "expected head sha" skips the PR. Limits on the injected clock: 25 min for a head's checks,
  15 min from green to merge, 60 min per PR, 3 h per run; a failed read is repeated after 15 s
  within the PR's time (#190). `SIGINT` or `SIGTERM` ends its wait at once and stops the run.
  Each event is one line `keep-current: PR #<n>: <event>`; the run ends with
  `keep-current: <a> merged, <b> skipped, <c> still waiting, <d> left alone` and one line per
  PR, and exits 0 only when every PR it was given (without a list: every PR that qualified at
  its first read) merged.
