# Agent identity

- **Agent identity.** Agent sessions act as the GitHub App `trellis-ai-workflow-agent` (#29),
  installed on selected repositories only. `tools/identity/app-token.mjs` (Node builtins only)
  reads a config outside the repo (`$ALETHA_APP_CONFIG`, default
  `~/.config/aletha/agent-app.json`: `appId`, absolute `privateKeyFile`, optional
  `installationId`). The private key is refused when it lies inside the repository or group or
  others can access it (`chmod 600`). It signs a 10-minute App JWT
  ([GitHub: generating a JWT](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-json-web-token-jwt-for-a-github-app)),
  refuses an installation whose `repository_selection` is not `selected`, and mints an
  installation token narrowed to `policy.board.repo`. The token lives 1 hour
  ([GitHub: authenticating as an installation](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/authenticating-as-a-github-app-installation));
  `tokenSource` caches it in memory only and mints a new one when fewer than 10 minutes remain.
  Nothing is written to disk, and neither key, JWT nor token is printed: `check` prints the App
  slug, installation, repository and expiry; `exec -- <cmd>` puts the token into the child's
  `GH_TOKEN` only; `git-credential get` answers git on a pipe for `https://github.com` alone and
  refuses a terminal; error messages name the endpoint and status. The installation must belong
  to the owner of `policy.board.repo`. `proofEnv` points `ALETHA_APP_CONFIG` at a path that
  cannot exist, so proofs (local and in CI) cannot mint, and `gate:secrets` finds `ghs_` tokens
  and private-key headers in anything git would commit.
  **Workflows probe** (#130 step 0, recorded on #29): without the Workflows permission GitHub
  appears to judge a newly pushed branch by its tree against the default branch (inferred from
  these two pushes, not documented). As the App, a branch
  `probe/workflows-130` at the commit before #129's merge (no commit of its own, but an older
  `.github/workflows/protected-paths.yml` than `main`) was refused with
  `refusing to allow a GitHub App to create or update workflow … without workflows permission`;
  the same branch with a commit of its own and then `git merge origin/main` (a merge commit whose
  workflows equal `main`'s) was accepted. So a ticket branch cut from an up-to-date `main` that
  merges a newer `main` pushes fine as a new branch; one whose workflow files differ from
  `main`'s does not. Not probed: updating an already pushed branch with a merge that brings in a
  newer `main`'s workflow change (the catch-up's update-branch call, #157, is such an update). The
  owner then grants `Workflows: Read and write` (checklist on #29), after which workflow tickets
  ship as the App too.
- **Ticket tools' identity (#125).** `identity.agent` in `.aletha/policy.json` (`"shared"`, also
  when the key is absent, or `"app"`; both validators accept only these) selects who
  `tools/ticket.mjs` acts as on GitHub; `selectIdentity` in `tools/ticket/identity.mjs` decides per
  command. `ALETHA_IDENTITY=shared` in the environment is the rollback lever: that one invocation
  acts as the ambient login and says so; any other value is refused. `coverage` always keeps the
  ambient credentials: it is read-only, and in CI only the workflow token exists, no App config.
  `start` and `ship` print `acting as <slug>[bot] (GitHub App <id>)` or
  `acting as the shared login (<reason>)`, and the PR body's `## Identity` section says who pushed
  and opened the PR and whether and by whom auto-merge is armed. Under `shared` every call is the
  one it was before. Under `app` (`tools/ticket/actor.mjs`): every `gh` call except the tracker's
  gets the installation token as `GH_TOKEN`, the other token variables removed; `git fetch`,
  `pull` and `push` get it as an HTTP header through `GIT_CONFIG_COUNT`/`GIT_CONFIG_KEY_n`/
  `GIT_CONFIG_VALUE_n` (never argv, so neither `ps` nor an error message shows it): the
  credential-helper lists (`credential.helper`, and per URL for `https://github.com/` and each of
  origin's URLs) reset to empty, so no stored login answers a 401, and for the same URLs the extra
  headers reset and set to `AUTHORIZATION: basic <base64 of x-access-token:<token>>`; no prompt, no
  askpass program. git sends only the most specific `http.<url>.extraheader` list for the remote
  URL, and command-line config (`GIT_CONFIG_PARAMETERS`) comes after these entries, so before the
  first such call `git config --get-urlmatch http.extraheader` must show exactly the App's header
  for every origin URL; anything else is refused. Every fetch and push URL of `origin` (`--all`)
  must be an `https://github.com/` URL (an SSH remote would push with the owner's key). git
  subcommands get this by role, so no call site can forget it: `fetch`, `pull`, `push` carry the
  header, `commit` and `merge` name the bot user (`<id>+<slug>[bot]@users.noreply.github.com`,
  from `GET /users/<slug>[bot]`; `start`'s criteria freeze, `ship`'s evidence commit and its merge
  of `origin/main`). The merge call (`gh pr merge`, armed or, in `poll` mode, direct) names no
  author address under any identity (#188): GitHub's merge API takes an address
  (`authorEmail`, "the email address to associate with this merge",
  [GraphQL reference](https://docs.github.com/en/graphql/reference/pulls); `gh pr merge -A` passes
  it through unchanged, [cli/cli#8000](https://github.com/cli/cli/issues/8000)), its merge box offers
  only the merging account's verified addresses
  ([Merging a pull request](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/incorporating-changes-from-a-pull-request/merging-a-pull-request)),
  and on PR #187 it refused the bot's noreply address: "does not have a verified email, which is
  required to enable auto-merging". A squash commit is authored by whoever opened the pull
  request, with every other commit author as co-author
  ([changelog 2019-12-19](https://github.blog/changelog/2019-12-19-improved-attribution-when-squashing-commits/)),
  and the App opens the PRs, so the bot should author the squash commit without an address.
  Unverified until the first PR the App arms and GitHub merges after #188: that the squash
  author is the bot's noreply address, and that an App with no verified address may arm
  auto-merge at all. The tools are
  synchronous, so `tools/identity/sync-token.mjs` runs `appTokenSource`
  (`tools/identity/app-token.mjs`, still the only code that reads the key) in a worker thread and
  waits with `Atomics.wait`: the token stays in the process's memory, cached by `tokenSource` and
  minted anew once fewer than 20 minutes remain (the longest call, `gh pr checks --watch`, runs up
  to 15), and never enters `process.env`, so the gate and evidence runs `ship` starts cannot see
  it. git hands its environment to the pre-push hook, so `.githooks/pre-push` removes every
  `GIT_CONFIG_KEY_n`/`GIT_CONFIG_VALUE_n` before it runs the gate. A call that must act as the App
  and cannot (no config, a refused mint, GitHub's 403 other than a rate limit, a 401 for an expired
  or revoked token) is a refusal naming the call and, for a 403, the App permission it needs;
  nothing is retried as the ambient login. Inside `ship`'s wait loops a mint that got no answer
  (a network error, a 5xx, no answer from the token worker) is a failed read instead (#220,
  `ghRead` in `tools/ticket/github.mjs`): read again within the wait's deadline, and at it the PR
  stays armed, as for any failed read (#190); a mint GitHub refused stays a refusal there too.
  Two things stay on the ambient login, stated in the
  output: the `github-project` tracker, because an App cannot use a user-owned Project (the
  `github-labels` tracker acts as the App; [Ticket tracker](ticket-tracker.md)), and `coverage`. `ship`'s ruleset
  precheck compares by identity: as the App it leaves out the bypass actors, which an App token
  cannot see, and says so ([Ruleset drift](ruleset.md), "Ship precondition").
- **Rollback.** If the App path breaks: set `ALETHA_IDENTITY=shared` in the session and start
  sessions without the launcher. The ticket tools then use the ambient login again and say so,
  in their output (`acting as the shared login (ALETHA_IDENTITY=shared overrides identity.agent "app")`)
  and in the PR body's `## Identity` section. Then the owner authors a PR that sets
  `identity.agent` back to `"shared"` and `tracker.adapter` back to `"github-project"` in
  `.aletha/policy.json` and merges it through the admin bypass ("Merge without waiting for
  requirements to be met"); the ruleset need not be relaxed. The label tracker never wrote the
  Project, so the board's Status of open items is as old as the cutover: set it on the board
  before the next `next`.
