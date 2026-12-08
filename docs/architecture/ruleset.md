# Ruleset drift

- **Ruleset drift.** Native auto-merge merges as soon as GitHub finds the PR mergeable, so it is
  only as strong as the ruleset on `main`. `.github/ruleset-main.json` (protected) holds the
  expected ruleset as a readable, order-independent subset without ids or timestamps:
  `{ schema: 1, branch, bypass_actors, rules: { <rule type>: { <parameter>: <value> } } }`; today
  `deletion`, `non_fast_forward`, `required_linear_history`, `pull_request` (every parameter the
  API returns, squash only, review threads resolved, one approval, code-owner review, stale
  approvals dismissed) and `required_status_checks` (the three checks of [Required checks](security-checks.md), strict, enforced on
  create), with the admin bypass of the solo preset (see [Code-owner enforcement](code-owner-enforcement.md)).
  `tools/lib/ruleset.mjs` compares it with the response of
  `GET /repos/{owner}/{repo}/rules/branches/main` (the active rules from
  every ruleset that applies): each expected rule type must exist with every listed parameter
  equal, arrays compared as sets; a required check counts only with its context and its
  `integration_id`. Extra rules and extra required checks are not drift (they only tighten); of
  several rules of one type (several rulesets), one that matches is enough. A response that is not
  a list of typed rules is a problem, never silence. Repo settings are not part of it: the
  `pull_request` rule's `allowed_merge_methods` decides the merge method, and
  `allow_auto_merge: false` only makes `gh pr merge --auto` fail, so `ship` refuses loudly.
  - **What a token sees.** GitHub lists both rules endpoints (`rules/branches/{branch}`,
    `rulesets/{id}`) under the "Metadata" repository permission (read), for user and installation
    access tokens
    ([REST: rules](https://docs.github.com/en/rest/repos/rules?apiVersion=2022-11-28);
    [permissions for GitHub Apps](https://docs.github.com/en/rest/authentication/permissions-required-for-github-apps#repository-permissions-for-metadata)),
    and the Actions `GITHUB_TOKEN` is an installation access token
    ([GITHUB_TOKEN](https://docs.github.com/en/actions/concepts/security/github_token)). The
    `permissions:` key has no `metadata` entry, so a workflow can neither grant nor withhold it,
    and the current docs do not say outright that the token carries it (GitHub's older App docs
    said metadata is read-only by default and forced on with any repository permission).
    Unverified here until the first run after merge; if the token lacks it, the call fails and
    the job files a `ruleset-drift` issue instead of passing. `bypass_actors` of a ruleset is
    returned only to a caller with write access to the ruleset (same REST page, "Get a repository
    ruleset"), that is the "Administration" permission, which is not among the permissions a
    workflow can grant `GITHUB_TOKEN`
    ([workflow syntax, `permissions`](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#permissions)).
    Merge-related repo settings (`allow_auto_merge`, merge methods, `delete_branch_on_merge`) are
    shown only with `contents: read` and `contents: write`
    ([REST: repositories](https://docs.github.com/en/rest/repos/repos?apiVersion=2022-11-28#get-a-repository));
    the job has `contents: read` only. So the scheduled job sees the active rules of `main` and
    nothing about bypass actors or repo settings, and says so in its output
    (`bypass actors: not checked …`). `ship` has the same limit under `identity.agent: "app"`
    (the App has no Administration permission); under `shared` (the owner's token, an admin) it
    also compares the bypass actors.
  - **Drift job.** `.github/workflows/ruleset-drift.yml` (job `ruleset-drift`, daily and on
    `workflow_dispatch`; `contents: read`, plus `issues: write` for the job) checks out `main`
    (also when dispatched on another ref), fetches the rules with the workflow token and runs
    `node tools/ci/ruleset-drift.mjs --live <file>`, which ends in `ruleset ok: <n> rules` or names
    every problem and exits 1. It fails closed: an API error, a non-zero exit or a missing result
    line fails the job, and any failure files one issue labelled `ruleset-drift` and `needs-human`
    (labels created when missing, never overwritten) unless an open `ruleset-drift` issue with the
    job's title, filed by the Actions bot, exists (as `trustedMainRed` counts `main-red`). It never
    uses `main-red`: only the owner can change repo settings, and `main-red` would stall `next`.
    Scheduled workflows run only from the default branch, so the job runs `main`'s code. The
    expected file must name `"branch": "main"`, the branch both the job and `ship` read.
  - **Ship precondition.** Only when the plan would arm or merge (no protected file,
    `autoMerge.enabled`, a green `protected-paths` check), `ship` reads the expected file from
    `refs/remotes/origin/main` (never the branch's copy) and the live rules (REST, no GraphQL),
    and arms only when nothing differs. What it compares depends on the identity it acts as
    (`rulesetVerdict` in `tools/ticket/plan.mjs`, #130): as the App it compares the rules and
    their parameters (required checks with `integration_id`, the `pull_request` parameters, the
    rest of the file), never asks for the bypass actors, and prints
    `ship: bypass actors not visible to the App token; checked by the owner with node tools/setup/github.mjs`;
    as the shared login (or with `ALETHA_IDENTITY=shared`) it also reads each ruleset the rules
    come from, and a live bypass actor the file does not list is a difference. Otherwise, or when
    anything cannot be read, it prints and takes the human path with
    `ruleset on main differs from .github/ruleset-main.json: <problems>` or
    `ruleset on main could not be checked: <error>`, waiting for all checks rather than the
    required ones (the ruleset that names them is in doubt). The human path for any other reason
    reads nothing. The decision is `shipPlan` in `tools/ticket/plan.mjs`. **Limit:** the check
    runs once, before arming; a ruleset weakened while auto-merge is armed is caught only by the
    next daily run, and a bypass actor added live only by the owner's next
    `node tools/setup/github.mjs`: nothing automated covers the bypass list.
  - **Changing the ruleset on purpose.** `.github/ruleset-main.json` changes only in a
    human-merged PR, and the live ruleset is applied from it with `tools/setup/github.mjs --apply`
    (below), run from an up-to-date `main` after the merge, so the owner's admin token only ever
    runs merged code. Loosen: nothing turns red in between. A bypass actor added to the file is
    not drift for `ship`, and `--apply` adds it (the tool counts an expected actor missing live as
    a difference). A rule or check removed from the file is not drift either (extra live rules and
    checks only tighten), but the tool never removes live rules or checks: it lists them as
    `note:` lines, and the owner deletes them in the ruleset settings on GitHub after the merge.
    Tighten (a new rule, a new required check, a bypass actor removed) or change a parameter value:
    until the apply, the file asks more than the live ruleset, so `ship` takes the human path and
    a scheduled run may open a `ruleset-drift` issue; the owner applies right after the merge and
    closes the issue once a `workflow_dispatch` run is green. That window only sends PRs to a
    human, never arms more than the file allows.
  - **Applying the expected state.** `.github/repo-settings.json` (protected, `schema: 1`) holds
    the repository settings auto-merge depends on (`allow_auto_merge`, squash merges only,
    `delete_branch_on_merge`, squash commit title and message), the Actions settings of the
    workflow token (`default_workflow_permissions`, `can_approve_pull_request_reviews`), which fork
    pull requests wait for a maintainer's approval before their workflows run
    (`fork_pr_approval.approval_policy: "all_external_contributors"`: in a public repository every
    external contributor's does, #737; an interaction limit is left out, since GitHub lets one
    expire and it would turn into a difference by itself) and the
    Pages source (`pages.build_type: "workflow"`: `.github/workflows/pages.yml` deploys the website
    in `docs/site/`); every key is required and no other is allowed. `node tools/setup/github.mjs`
    (Stage 0, Node builtins; later `aletha setup github`) reads the live state over REST with the
    caller's `gh` login (`repos/{repo}`, `actions/permissions/workflow`,
    `actions/permissions/fork-pr-contributor-approval`, `pages`, where a 404 means
    Pages is off, `rules/branches/main`, the rulesets) and prints one line per difference
    (`ruleset: …` from `tools/lib/ruleset.mjs`, plus each expected bypass actor missing live;
    `repository.<key>: …`, `actions.<key>: …`, `fork_pr_approval.approval_policy: …`,
    `pages.<key>: …` or `pages: live off, …`; hidden bypass actors count as one), ending in
    `setup: in sync` or `setup: <n> difference(s)`; extra live rules and checks are `note:` lines.
    With `--apply` it refuses before any write unless the token is a user token with admin rights
    on the repository that sees the bypass actors: the Actions token (`GITHUB_ACTIONS`), an
    installation token (`ghs_…` in `GH_TOKEN`/`GITHUB_TOKEN`, or no `permissions` in
    `GET repos/{repo}`) and a token without `admin` are refused by name. It then writes only the
    differing items: `PATCH` the repository keys, `PUT` the Actions settings, `PUT` the fork pull
    request approval (`actions/permissions/fork-pr-contributor-approval`), `PUT` the ruleset
    named `main` with its live rules and conditions, the expected parameters (required checks: the
    live list plus the expected ones), extra rules kept, `enforcement: active` and exactly the
    expected bypass actors (`POST` a new one on the default branch when none is named `main`), and
    last `POST` the Pages site when Pages is off or `PUT` its build type (last, so a plan without
    Pages for private repositories cannot keep the ruleset from being repaired). A
    failed write stops the run, naming each item applied, failed or not applied (exit 1). Once
    every write succeeded it reads everything again and exits 1 unless in sync; in sync it writes
    nothing. A ruleset named `main` with another target, or an answer without the fields a write is
    built from, fails closed naming the call. `--offline-check`
    validates both files without network. The owner runs it in his own terminal (not an agent
    session), after every merge that changes either file and now and then: since the App cutover
    (#130) its diff is the only check of the bypass actors, which neither an App token nor the
    workflow token can see; nothing automated covers them. The same holds for the fork pull
    request approval: the scheduled `ruleset-drift` run reads only `rules/branches/main`, so a
    policy changed back by hand shows only in the owner's run of `node tools/setup/github.mjs`.
    Agents may run the diff; the command
    guard denies them `--apply` (advisory), and the App has no Administration permission, so its
    token cannot write these settings anyway.
