# One command and the CI jobs

- **One command.** `pnpm gate` (`node tools/gate/run.mjs`) without flags runs every check of both
  phases. It runs that way in `.githooks/pre-push` and locally. The Claude Code and omp stop hooks
  run the same checks of both phases through the product (#246): `tools/hooks/stop.mjs` launches
  `node tools/vendor/trellis.mjs hook stop`, which runs `gate run --changed` over
  `.trellis/gate.json` (no row sets `files`, so every row runs; each row is
  `node "$TRELLIS_GATE_JUDGE/tools/gate/run.mjs" --row <id> --root "$TRELLIS_GATE_ROOT"`, which
  without `--root` is the checkout's own runner on the checkout; [Self-hosting](self-hosting.md))
  one check after another within the config's
  `budgetSeconds` of 150; a spent budget shows the checks that ran, the one that timed out and
  the ones not run. CI splits it into two jobs of `.github/workflows/gate.yml`:
  - **`gate`**, a required status check on `main`, checks out the PR head into `pr/` and the
    default branch's current tip (`tools/`, `.nvmrc` and `.trellis/policy.json`, sparse) into
    `base/`. Not `pull_request.base.sha`, which stays at the commit the PR was opened or last
    pushed against, and not the PR's target branch, which any pushed branch can be. It runs
    `node base/tools/gate/run.mjs --phase static --only repo-files --root pr` before anything is
    installed, installs `pr/` with `--frozen-lockfile --ignore-scripts` and without a dependency
    cache (a cache entry from a PR-scope run is restored first and is PR-controlled), then runs
    `node base/tools/gate/run.mjs --phase static --root pr` and
    `node base/tools/ticket.mjs coverage --root pr` (read-only token; the issue's repo comes from
    the base's policy). It executes the base's Stage 0 code (dependency-free, so `base/` needs no
    install), the tool packages from `pr/node_modules` (pinned by the protected `pnpm-lock.yaml`
    and root `package.json`, so they differ from `main` only in a human-merged PR; the
    `repo-files` step keeps committed `node_modules` entries out, since dependency-cruiser loads
    its optional transpilers from there at startup), pnpm in the version the protected root
    `package.json` names, and the PR's protected config that loads code: `eslint.config.js`,
    `eslint.config.ratchet.js` and `.dependency-cruiser.cjs`. `tsc --noEmit`, Prettier,
    dependency-cruiser and the Stage 0 checks otherwise only read PR files. The workflow also runs
    on `edited`, so a PR retargeted to `main` is judged again instead of keeping a verdict from a
    run against another base branch.
  - **`gate-exec`** checks out the PR head, installs it the same way (with the dependency cache),
    runs `pnpm gate --phase exec --durations` and `node tools/evidence.mjs rerun --check`, on pull
    requests and dispatched runs only (#357: not on a push to `main`, see [Which event runs which
    job](security-checks.md)), then builds and uploads the evidence page ([Evidence page in
    CI](evidence.md)). No `run:` step gets a token (the upload action authenticates with the
    runner's runtime token). It is a required check, next to `gate` and `workflow-lint`. Between the
    exec gate and the evidence re-run,
    `pnpm exec playwright install --with-deps --only-shell chromium` fetches the browser for proofs
    (#156): Chrome Headless Shell and FFmpeg (video) from Playwright's CDN, at the builds the exact
    `playwright` root devDependency names (the lockfile pins the version, the version pins the
    browser revision), plus their OS libraries through apt. The step is uncached: restoring browsers
    takes about as long as downloading them, the OS libraries cannot be cached
    ([Playwright: CI](https://playwright.dev/docs/ci), "Caching browsers"), and a cache entry a
    PR-scope run saves is PR-controlled. Only proofs may launch a browser, never unit tests, so
    `pnpm gate` runs without one (in `gate`, the stop hook and pre-push); the exec gate runs before
    the browser is installed, so a unit test that launches Playwright's bundled browser fails there.
    On a developer or agent machine the browser comes from
    `pnpm exec playwright install --only-shell --no-remove chromium`,
    once per machine, into Playwright's shared cache outside the repo; `--no-remove` keeps the builds
    other Playwright installations use. A proof without it fails with one line naming that command
    (`fixtures/playwright/probe.mjs`).
- **Red main line.** A failing `gate` run on a push to `main`, a failing `gate`, `gate-exec` or
  `workflow-lint` in a `gate.yml` run dispatched on `main`, and a failing daily or dispatched
  `audit` of `main` (`audit.yml`) open
  a `main-red` issue; `node tools/ticket.mjs next` returns it before any other ticket. Only an
  issue the Actions bot filed counts (`trustedMainRed`): a `main-red` label set by anyone else
  lifts no `start` rule.
