# This repo vs. the product

This repo runs Aletha on itself, with five deliberate differences; a sixth, temporary one ended on
2026-12-01 ([Actions out of minutes](actions-out-of-minutes.md)).

- **Auto-merge override.** This repo auto-merges PRs without protected paths from day 1 instead of
  from level 3; the override in `.aletha/policy.json` (`autoMerge.override`) does not expire.
  Turn it off with `autoMerge.enabled: false`. Revisited by the ticket "K-1 `aletha level` with
  criteria and measured values", which measures this repo's actual level.
- **Solo preset with an admin bypass.** Agents act as the App `trellis-ai-workflow-agent[bot]`
  through the `github-labels` tracker (#130; the tools no longer write the board `AlxBiermann/1`,
  only its built-in "Item closed → Done" still runs). The `main` ruleset requires one approval and the
  code owner's review (#129): the `protected-paths` job's bot approval fills the count for PRs
  that need no human, the owner approves the App's protected PRs as code owner and merges them,
  and he merges protected PRs he authored himself through the pull-request-only admin bypass.
  Such a merge may be behind `main` or skip failed checks, and a push to `main` runs only the
  static `gate` (#357), so after it he runs `gh workflow run gate --ref main` (the full set on
  the merged tree; a red run opens a `main-red` issue). A
  team keeps `bypass_actors: []`. Until the owner's token is out of the sessions' reach (#132), an
  agent that bypasses the launcher on purpose can still use it ([Still exposed](base-judges-pr.md)).
- **Stage 0 tools.** The evidence tooling and the gate's standalone checks are hand-written
  scripts in `tools/`, not the product CLI. Superseded step by step by the ticket "Self-host:
  replace Stage 0 scripts with promoted CLI" (#25) in human-merged PRs. Since #404 Stage 0 has no
  gate runner: every row of `.aletha/gate.json` is a product built-in, the judged tree's tool or a
  script of the judge, run by the vendored bundle through `tools/gate/launch.mjs`. The stop hooks
  run the product's `aletha hook stop` from the vendored bundle (#246); `tools/hooks/stop.mjs`
  stays only as their entry.
- **Protected instruction surface.** On the owner's decision of 2026-11-18 (#55), the files that
  instruct every later agent session and the lockfile that decides what the gate's tools are need a
  human merge: `AGENTS.md`, `.agents/skills/*/SKILL.md`, every `**/scripts/**` folder (skill
  helpers, package scripts), and `pnpm-lock.yaml`, so every dependency change. Skill references and
  feature maps stay unprotected: they instruct, they do not judge. The one exception is the
  reviewer's checklist, `.agents/skills/review-pr/references/**` (#344): the review that judges a
  PR applies it, so a PR must not rewrite it alone. Workspace `packages/*/package.json` files stay
  unprotected until the separate agent identity (#29): with `--frozen-lockfile` a dependency change
  in them also changes the protected lockfile, and CI no longer runs their scripts (#45). Since #216
  every `pnpm-lock.yaml`, `pnpm-workspace.yaml` and `.pnpmfile.*` at any depth is protected, and
  so is each reference fixture's `fixtures/reference/*/package.json`: a fixture is its own pnpm
  workspace, and the `fixtures` job (#161) installs it and runs its `smoke` script. The fixture's
  source, `vite.config.*` and `smoke.mjs` stay agent paths: that job runs them as PR code with a
  read-only token and no secret.
- **Required checks bound to GitHub Actions.** The `main` ruleset binds the required check `gate`
  to the GitHub Actions app (integration id 15368), set by the orchestrator on the owner's decision
  of 2026-11-18 (#55); `gate-exec` and `workflow-lint` are bound the same way. A commit status with
  one of these names from any other source does not satisfy it. `.github/ruleset-main.json` pins
  the binding (see [Ruleset drift](ruleset.md)).
