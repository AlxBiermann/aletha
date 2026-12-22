# Code-owner enforcement

- **Code-owner enforcement (#129).** The `pull_request` rule of the `main` ruleset requires one
  approval (`required_approving_review_count: 1`), the code owner's review for every changed file
  that has one (`require_code_owner_review: true`) and dismisses approvals when the diff changes
  (`dismiss_stale_reviews_on_push: true`); `require_last_push_approval` stays false. The
  `protected-paths` job approves, as `github-actions[bot]`, every PR that needs no human. Every
  file that needs a human is owned by `@<codeOwner>` in the base branch's CODEOWNERS
  (`gate:codeowners`), and the bot is no code owner, so its approval only fills the count of a PR
  whose every file is unowned: the control is CODEOWNERS, the job only keeps agent-path PRs
  automatic. One class would be unowned: a case variant of a protected name inside `agentPaths`
  (`packages/x/Scripts/a.mjs`, `docs/x/agents.md`) needs a human but no CODEOWNERS line owns it
  (CODEOWNERS matches case-sensitively, and no rendering can list every casing). Since #141
  `gate:codeowners` refuses a tree that holds such a file, one line per file naming the protected
  pattern and the fix (rename it to the pattern's case or move it out of `agentPaths`), so the
  required check `gate` is red and the PR is not mergeable; `aletha gate codeowners --check`, the
  command of the row since #593, applies the rule over `git ls-files -co --exclude-standard`
  (`fixtures/codeowners/unowned.json` pins its lines). Case is ignored as
  `humanMergeFiles` ignores it and, when that finds no pattern, after writing as their letters
  the twelve non-ASCII characters that a Unicode case mapping turns into ASCII letters only (the
  long s, the Kelvin sign, both sharp s, the dotless i, the ligatures U+FB00 to U+FB06): APFS
  opens `tsconfig.json` for `tſconfig.json` and `tsconﬁg.json`, and `humanMergeFiles` does not
  ask for a human there. A variant outside `agentPaths` (`Tools/x`) is owned by `*` and is
  accepted.
  Why one approval and not zero: whether
  code-owner review blocks anything with zero required approvals is undocumented, and one report
  saw code-owned PRs merge with zero
  ([Decepticon ADR 0012](https://github.com/BitterSecurity/Decepticon/blob/main/docs/adr/0012-retire-codeowners-merge-gate.md)).
  - **What gets approved.** The list step reads the PR once (`changed_files`, `head.sha`,
    `head.repo.full_name`, `base.ref`); the head must equal the event's
    `pull_request.head.sha` (the commit the check belongs to) before the listing and again after
    it, else the job is red ("the run for <sha> judges it"). The verdict is unchanged (base
    policy, Stage 0 `humanMergeFiles`, NUL count equal to the result line). Only after a clean
    verdict, only for a head repository equal to this repository, only when both the base the
    run was started for (`pull_request.base.ref` of the event, whose policy and `tools/` were
    checked out) and the PR's base now equal the default branch, so a PR retargeted to `main` is
    approved only by the run its `edited` event starts there, and only when no undismissed bot
    approval exists at that head, the Approve step posts
    `POST …/pulls/{n}/reviews` with `commit_id` = the checked head and `event=APPROVE`. A failed
    read or `POST` (422 while Actions may not approve) is a warning and a step-summary section
    naming `actions.can_approve_pull_request_reviews` and `node tools/setup/github.mjs --apply`;
    the check stays green because its conclusion is the verdict, and the missing approval keeps
    the PR unmerged. Runs of one PR share the concurrency group `protected-paths-<n>` without
    `cancel-in-progress`: a newer run waits for the running judge, and GitHub cancels a run still
    pending when a newer one queues, so an older run never approves after a newer one judged.
    `ship` skips cancelled `protected-paths` runs and takes the latest other one.
  - **Ticket author in CI (#789).** Paths are not the only reason a PR needs the code owner:
    like `ship` since #742, the Approve step withholds the bot's approval from a PR that names a
    ticket neither `codeOwner` nor the App wrote. It runs `node tools/ci/ticket-author.mjs` from
    the base branch on the PR it read (never the PR's code), which takes the tickets the PR names:
    a closing keyword in its body (`#N`, `<this repo>#N` or the issue's URL, read more widely
    than GitHub does), the head branch `<branchPrefix><N>-…` (`issueFromBranch`, as `ship` reads
    it) and GitHub's own `closingIssuesReferences` (sidebar links included). It reads each one's
    REST author and approves only when every one is the code owner (case ignored) or the App's
    bot `aletha-ai-workflow-agent[bot]` with type `Bot` (`APP_BOT` there: CI holds no App token
    to ask for the slug, so a renamed App waits for the owner until that line changes). Anything
    else withholds: an unreadable ticket or link list, a full page of links, more than 20
    tickets, or output other than one `approve: ` line. The step then dismisses every `APPROVED`
    review of `github-actions[bot]` at any head (an `edited` body that newly names a stranger's
    ticket loses the approval of the same head), writes a notice and an "Approval withheld"
    summary and stays green, so the ruleset's one required approval must come from someone with
    write access, the code owner for this repository. A withdrawal that fails labels the PR
    `protected-paths` and fails the check, so a surviving bot approval does not go unseen. The
    rule holds only for a PR that names its ticket: one that names none is approved as before.
    `ship` always names it (`Closes #N` and the ticket branch).
  - **Withdrawal.** On a human verdict the job dismisses every `APPROVED` review by
    `github-actions[bot]` (never another reviewer's) before it labels the PR and fails; a failed
    list or dismissal is an `::error::`, the label is still set, the check is red either way. A
    push or a retarget that changes the PR's diff (a new commit, a conflict resolved in a merge,
    another base) makes the ruleset dismiss every approval, the owner's included; a merge of
    `main` that leaves the diff unchanged ("Update branch", `ship`'s catch-up) keeps them: the
    owner's approval on #211 and the bot's on #271 and #311 moved to the update's head, as
    GitHub's
    [changelog 2023-06-06](https://github.blog/changelog/2023-06-06-security-enhancements-to-required-approvals-on-pull-requests/)
    says ("Facts"). The new run judges the new head, and a push that removes a protected change
    again gets a new bot approval and loses the label. `edited` (title, body, base) judges the
    same head again: no second approval, or the withdrawal. An error in the list or verdict step
    approves and withdraws nothing: a push that changed the diff already dismissed approvals of
    older heads, but a bot approval carried over by a merge of `main` stands; a file that the
    merged `main` newly protects is owned in `main`'s CODEOWNERS too (`gate:codeowners`), so the
    code-owner review still holds the PR (a case variant inside `agentPaths`, which no
    CODEOWNERS line owns, is red in `gate:codeowners` instead).
  - **`pull_request_target` and its Actions policy (#660).** The job keeps `pull_request_target`
    because that event runs the workflow, `.aletha/policy.json` and `tools/` of the base branch:
    its checkout takes the base branch's commit (no `ref:`, `persist-credentials: false`) and it
    never checks out or runs the PR's code, so a PR cannot weaken the judge that approves it, and
    the token may still write the review and the label for a fork's PR. `pull_request` would run
    the PR's own copy of the workflow and tools. Since the repository is public, GitHub's
    [default policy](https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target#default-policy-for-pull_request_target)
    blocks every `pull_request_target` workflow (enforced since 2026-12-02); without an allowing
    policy the job ends in `startup_failure` (first on #645, #658 and #659), and with the check
    missing no PR gets the bot approval. So `.github/repo-settings.json` declares a repository
    Actions policy under `actions_policy`
    ([REST: Actions policies](https://docs.github.com/en/rest/actions/policies)): named
    `protected-paths judge`, enforcement `active`, the condition
    `workflow_path.include: [".github/workflows/protected-paths.yml"]` and one rule
    `restrict_action_events` with `allowed_events: ["pull_request_target"]`, no actor restriction.
    `node tools/setup/github.mjs` finds it by name and reports a missing policy, another
    enforcement, other workflows (another include, or no condition, which targets all of them)
    and other events or rules as differences (key and list order do not count); `--apply`
    creates it (`POST …/actions/policies`) or replaces them (`PUT …/actions/policies/{id}`).
    `--offline-check` refuses an `actions_policy` without a workflow path or with an empty one,
    without a rule, or with a rule that is not a `restrict_action_events` or
    `restrict_actions_actors` object holding only `type` and `parameters`, whose parameters hold
    only a non-empty `allowed_events` of GitHub's event names or `allowed_actors` of objects with
    an integer `id` and a known `type`.
    GitHub applies every policy that matches a workflow, so another active repository policy
    over `protected-paths.yml` could still block the event: its path, a glob (`**`, `**/*.yml`,
    `.github/workflows/*.yml`), `~ALL`, an empty include or no condition, minus its excludes. The
    list (`GET …/actions/policies?has_parents=false`) names each policy without its conditions,
    so the command reads every repository policy in full and reports each such one as a
    difference that `--apply` leaves to the owner, who changes or deletes it by hand
    (`tools/setup/other-policies.mjs`). Globs go through `tools/lib/glob.mjs`, whose `**` and `*`
    cross `.github` (`path.matchesGlob` does not); each choice fails closed: includes ignore
    case, excludes keep it, and an include with a character that matcher does not read
    (`{}[]!`) counts as a match. A policy whose rules all restrict events and allow every event
    the declared policy allows cannot block it and is not reported. Organization and enterprise
    policies are not read; a user-owned repository has none.
  - **Who can forge it.** A PR that edits the workflow, `.aletha/policy.json`, `tools/` or any
    `CODEOWNERS` is judged by `main`'s copies, is protected, and is owned in `main`'s CODEOWNERS:
    it cannot approve itself (a job test holds the verdict on exactly that list). Any workflow
    with `pull-requests: write` approves as the same bot once the setting is on, so whoever can
    push a workflow file to any branch can forge a bot approval; it fills only the count, which
    would matter only for the unowned case variant, and `gate:codeowners` refuses that class
    (#141). Since #130 agents act as the App,
    which can neither merge past the review requirement, edit the ruleset or the Actions
    setting, nor approve a PR it authored. At tier convention the owner's token stays reachable
    to a session that bypasses the launcher on purpose ([Still exposed](base-judges-pr.md)): with it an agent can
    merge any PR through the admin bypass with the merge API (`gh pr merge` without `--auto`;
    the command guard is advisory), edit or delete the ruleset and the Actions setting, and
    approve the App's PRs as the code owner. #132's isolated tier closes that.
  - **Presets.** Solo (this repo, owner decision D4 on #29): the owner cannot approve his own PR
    ([required reviews](https://docs.github.com/en/pull-requests/how-tos/review-pull-requests/approving-a-pull-request-with-required-reviews):
    "Pull request authors cannot approve their own pull requests"), so the expected ruleset lists
    `{ "actor_type": "RepositoryRole", "actor_id": 5, "bypass_mode": "pull_request" }`: repository
    admins may bypass on pull requests only
    ([REST: rules](https://docs.github.com/en/rest/repos/rules), `bypass_actors`). An admin token
    can edit the ruleset anyway, so the bypass adds no power to a stolen owner token; the App is
    no admin. A community test found that a bypass actor's auto-merge never merges a PR that
    lacks an approval, only a direct merge does
    ([discussion 208718](https://github.com/orgs/community/discussions/208718)), so `ship`'s
    armed auto-merge never uses the owner's bypass. Team (several people, someone else reviews):
    `bypass_actors: []`.
  - **Facts.** Verified from GitHub's docs: code-owner review applies only to changed files with
    a code owner, and approvals must come from "reviewers with write permissions"
    ([available rules](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets),
    "Require a pull request before merging"); an approval is dismissed as stale "If the diff
    changes from this state (for example, because a contributor pushes new changes to the pull
    request branch or clicks **Update branch** …)" (same page), `dismiss_stale_reviews_on_push`
    reads "New, reviewable commits pushed will dismiss previous pull request review approvals"
    ([REST: rules](https://docs.github.com/en/rest/repos/rules)), and "Merge bases changing under
    a pull request will preserve approvals in most situations where no new changes are
    introduced"
    ([changelog 2023-06-06](https://github.blog/changelog/2023-06-06-security-enhancements-to-required-approvals-on-pull-requests/));
    the workflow token approves only with "Allow GitHub Actions to create and approve pull
    requests"
    ([Actions settings](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository));
    dismissing a review "on a protected branch" needs an admin or the dismissal list
    ([REST: reviews](https://docs.github.com/en/rest/pulls/reviews#dismiss-a-review-for-a-pull-request)).
    Measured on this repo (issue timelines and the reviews API, #317): the owner's approval on
    #211 survived his "Update branch" and moved to the update's head; the one
    `github-actions[bot]` approval on #271 and on #311 survived one and two update merges by the
    App (`PUT …/update-branch`, #157); the owner's approval on #225 survived his update merge and
    was dismissed by a later evidence commit of the agent, which changed the diff.
    Unverified: whether a `github-actions[bot]` approval counts toward the required count at all
    (the 2022 disclosures that made GitHub add the setting relied on it,
    [changelog](https://github.blog/changelog/2022-05-03-github-actions-prevent-github-actions-from-creating-and-approving-pull-requests/),
    [write-up](https://github.com/jeremylong/Bypassing-Required-Reviews); a December 2025 report
    says it did not count, [discussion 181487](https://github.com/orgs/community/discussions/181487));
    whether the workflow token may dismiss on `main`; the `actor_id` 5 of the admin role
    ([rest-api-description#4406](https://github.com/github/rest-api-description/issues/4406));
    whether it matters who performs an update (the docs do not say; an update by the App of a PR
    the code owner approved has not been observed yet).
  - **Transition.** (a) Merged, not applied: the live ruleset differs from the file, so `ship`
    takes the human path for every PR and the owner merges as before (zero approvals live); the
    job's approval fails with a warning while Actions may not approve; a scheduled
    `ruleset-drift` run may file an issue, which the owner closes after applying. (b) The owner
    runs `node tools/setup/github.mjs`, then `--apply`, in his own terminal right after the
    merge: one run writes the Actions setting before the ruleset. (c) Rollback, if bot approvals
    do not count or the job misbehaves: every PR then waits for an approval only the owner can
    give, and before #130 he authors them all, so he merges each through "Merge without waiting
    for requirements to be met (bypass rules)". The way back is a PR with
    `git revert <squash commit of #129>`, merged through the bypass, then
    `node tools/setup/github.mjs --apply`, which restores zero approvals, no code-owner review,
    no stale dismissal, no bypass actor and the Actions setting off.
  - **Post-merge probes** (recorded on #29): an unprotected PR gets the bot approval at its head
    and auto-merges with no human step; a protected PR gets none, shows the code-owner review
    requirement, `ship` ends in `awaiting human merge` with the `waiting for:` line, and only the
    bypass merges it; a push that adds a protected file to an approved PR loses the approval and
    the job's dismissal runs (record whether it may); `gh api repos/<repo>/codeowners/errors`
    returns no error; `node tools/setup/github.mjs` prints `setup: in sync`, and the ruleset UI
    shows "Repository admin" with "For pull requests only".
  - **`ship`.** It arms only on the expected ruleset (#99). The approval is posted before the
    `protected-paths` check completes, which `ship` waits for before it arms. While waiting for
    the merge it reads `reviewDecision`: `REVIEW_REQUIRED` 2 min after the checks went green
    ends in a refusal naming the job's summary and `can_approve_pull_request_reviews`
    (`mergeWaitDecision`, `tools/ticket/wait.mjs`). On the human path a `REVIEW_REQUIRED` PR
    gets the line `waiting for: an approving review by @<codeOwner> (code owner), …` and under it
    `run: ` with the owner's command for his own shell (`humanMergeHint`): approve and squash, or
    `--admin` when his own account opened the PR. The agent's command guard refuses both.
  - **Cancelling auto-merge says so (#264).** `ship` (on a PR from an earlier ship, on the human
    path, after a refusal) and `start` (resuming a red or pending PR) cancel a pending auto-merge,
    the owner's included (#42, #317). `disarmAutoMerge` (`tools/ticket/disarm.mjs`) reads the
    PR's `autoMergeRequest` first: none pending costs that one read, no cancel call and no line.
    A cancellation prints one line (`autoMergeCancelLine`, `tools/ticket/plan.mjs`): the PR, who
    had enabled it (the code owner, the App, another login), the site's reason, and the next step
    (the code owner enables it again after approving the new head; `ship` re-arms the App's on a
    PR that may merge by itself). A read that fails is repeated for 30 s as in #190; still unread,
    the cancel runs blind as before and the line says
    `could not tell whether auto-merge was armed`. The catch-up path prints its own line and adds
    none.
