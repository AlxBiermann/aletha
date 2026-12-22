# Reference fixtures

V-1 (the `verify-<app>` skill generator) and the web driver (`aletha drive web`) are accepted on
three reference repos: Vite/React, Next.js and Electron (#13). Each lives in its own folder
`fixtures/reference/<name>/`; this section is the shape every one of them keeps, so a new stack
only adds a folder. The Vite/React fixture came first (#161); Electron (#168) and Next.js (#166)
followed.
The workspace, install and CI details below describe the JavaScript fixtures. Other stacks
keep the app and smoke contract but use [native manifests](#fixtures-outside-javascript).

- **One app, three stacks.** Every fixture is the same small app titled `Aletha reference app`,
  so V-1's results compare across stacks: a counter button (`Count: <n>`); a todo list (labelled
  input `New todo`; Enter or `Add` appends; an empty input shows `Enter a todo first` and adds
  nothing); a `Dark mode` checkbox stored in `localStorage` that survives a reload (the PRD's own
  example, J2 step 1); `console.info("reference app ready")` on start. No network, clock or
  randomness. Each stack adds one thing only it has (Next.js a route handler, Electron an IPC
  call); the Vite app has none.
- **No Aletha hints inside.** No `.agents/`, feature map or `AGENTS.md` in a fixture: V-1 must
  find everything itself. What this repo uses to drive a fixture (a `verify-aletha` driver and
  feature map, such as `reference-vite-react`, `reference-next` and `reference-electron`) lives in
  the skill, outside the fixture.
- **Outside the root workspace.** A fixture has its own `package.json` (private, exact versions,
  the root's `packageManager`), its own `pnpm-workspace.yaml` and its own `pnpm-lock.yaml`. The
  workspace file is what makes the folder its own workspace root: without it, `pnpm install` in
  the folder installs the root workspace instead. The root workspace (`packages/*`) and lockfile
  stay untouched, so fixtures add nothing to the root install, `gate` or `gate-exec`.
- **What needs the owner.** Fixture folders sit inside the agent path `fixtures/**`, but the files
  that decide what a fixture installs need the owner (#216): its manifest
  `fixtures/reference/*/package.json` (the file the `discover` job finds, with the `smoke` script,
  `packageManager` and dependencies), and at any depth every `pnpm-lock.yaml`,
  `pnpm-workspace.yaml` (it can name a pnpmfile and a registry), `.pnpmfile.*` (runs during
  `pnpm install` even with `--ignore-scripts`) and `.npmrc` (pnpm still reads the registry and
  auth from it). The app source, `index.html`, `vite.config.*`, `next.config.*` and `smoke.mjs`
  stay agent paths: the `fixtures` job runs them as PR code with a read-only token that no step
  gets, no secret and no cache, and they cannot change what is installed. No fixture holds another
  protected name (`tsconfig*.json`, `eslint.config.*`, `.gitattributes`, `AGENTS.md`, `CLAUDE.md`,
  `CODEOWNERS`, a folder named `scripts`), so the apps are JavaScript, with browser code and JSX in
  `.jsx` files (root ESLint lints `.js`, `.mjs` and `.cjs` as Node code and skips `.jsx`), with
  one exception: Angular's compiler needs TypeScript and a `tsconfig.json`, so that fixture's
  `tsconfig.json` needs the owner too (**Angular** below). Build
  output stays git-ignored, in a folder named `dist/`: the root `.gitignore`, `.prettierignore`
  and ESLint config skip it at any depth, while a `.gitignore` inside the fixture would hide other
  build output from git only (the gate's `format` reads the root `.prettierignore` alone, ESLint's
  flat config no `.gitignore`). A fixture's lockfile is audited by the `audit` job of
  `fixtures.yml`, not by `audit.yml`'s `audit` (see "CI job `audit`" below).
- **Root gate checks need no ignore entry.** `format` checks the fixture (its lockfile is ignored
  at any depth), `lint` sees only the fixture's `.js`, `.mjs` and `.cjs` files (`smoke.mjs`, the
  bundler config, the Next.js route handler, Electron's `main.js`, `preload.cjs` and
  `renderer.js`), `typecheck`, `test` and `boundaries` read only `packages/` and `tools/`,
  `secrets` scans the fixture like any committed file, and `map-drift` sees it through its feature
  map.
- **Install scripts.** The Vite/React fixture installs 20 packages, none with a `preinstall`,
  `install` or `postinstall` script; its native parts (rolldown, lightningcss, fsevents on macOS)
  are optional platform packages. So `pnpm install --frozen-lockfile --ignore-scripts` leaves
  nothing unbuilt. The Next.js fixture's lockfile holds 54 packages over all platforms (22 install
  on macOS), none with such a script or a `binding.gyp` at its root; `@next/swc-<platform>`,
  `@img/sharp-<platform>` and `@img/sharp-libvips-<platform>` are optional platform packages
  (sharp serves `next/image`, unused). A new fixture checks the same before it is added.
- **Next.js offline.** `next build` and `next start` must open no connection beyond the loopback
  interface. Next.js 16.4 makes two network calls by default: telemetry to
  `telemetry.nextjs.org` (off only with `NEXT_TELEMETRY_DISABLED=1`, no config key: `smoke.mjs`
  sets it for every Next.js process and the `fixtures` job sets it too) and a query of npm's
  security advisories on every `next build` (`experimental.agentUpgrade: false` in
  `next.config.mjs`). It also writes an `AGENTS.md` into the app when `next dev` detects a coding
  agent (`agentRules: false`; a protected name and a hint V-1 must not find). `distDir: "dist"`
  keeps the build output under the ignored name above. The fixture has no TypeScript file, so
  `next build` writes no `tsconfig.json` or `next-env.d.ts`. The `reference-next` driver checks the
  build and start part after a local build: no recorded connection, nothing new for git.
- **Generated verify skill: Next.js** (#373, generated again by #507, #521 and #1172).
  `fixtures/verify-generated/next/verify-reference-app/` is what a fresh agent wrote on 2026-12-21
  by following the installed generator `create-verification-skill` from step 1, with the template
  after #1172, in a scratch copy of `fixtures/reference/next/` (tracked files only, `git init`,
  the fixture's install and build), copied here unchanged. It launches the built app with the
  package's own script, `pnpm run start -H 127.0.0.1 -p 0` with `NEXT_TELEMETRY_DISABLED=1`, waits
  for `✓ Ready in` and takes the address from the `Local:` line, so it binds no fixed port; its
  `doctor` refuses a missing install, a missing build (`dist/BUILD_ID`), an install of another
  lockfile and a build older than its sources, and names
  `NEXT_TELEMETRY_DISABLED=1 pnpm run build`. Four features are mapped, all four verified with a
  recorded run: `counter`, `todos`, `dark-mode` (the colours read with `style`, and the setting,
  on and off, kept over a `reload`) and the route handler `health-route` (`/api/health`, driven
  with `fetch`, no browser). What the generator needed for this stack is `references/next.md`,
  from `@aletha/verify-next` (#880): build before start and the build check in `doctor`
  (`next start` prints its ready line also without a build, then exits 1), the telemetry variable
  for every process, the address and the ready line on two lines, what server rendering means for
  a snapshot (a state equal to the server's default is asserted only after an action the browser's
  code answers, #507), and route handlers as features without a page. The skill has the same name
  as the Vite/React one, but each run's session and its screenshot folder
  `.aletha/.cache/drive/verify-reference-app-<feature>-<8 hex>/` carry a hash of the skill folder
  and root (#514), so the two skills' drives no longer share a browser session or a folder. To
  drive it here: `pnpm --dir fixtures/reference/next install --frozen-lockfile --ignore-scripts`,
  then `NEXT_TELEMETRY_DISABLED=1 pnpm --dir fixtures/reference/next run build`, then
  `node packages/cli/src/bin.ts verify drive <feature> --skill fixtures/verify-generated/next/verify-reference-app --root fixtures/reference/next`.
  The gate only lints the folder and its records (`verify lint --require-verified`); the drives
  need the fixture's install and run locally.
- **Smoke contract.** `pnpm --dir fixtures/reference/<name> run smoke` runs `smoke.mjs` at the
  fixture root (Node builtins only): builds if the stack has a build, starts the app on
  `127.0.0.1` on a free port (Vite: `vite preview --strictPort`; Next.js:
  `next start -H 127.0.0.1 -p <port>`), checks that `/` serves HTML containing
  `Aletha reference app` (Next.js: and that `/api/health` answers `{"ok":true}`), stops every
  process it started (also on failure, with a 60 s overall timeout), and prints `smoke ok: <name>`
  as its last line. Without the fixture's install it fails at once with `smoke failed: <name>: …`
  naming the install. It needs no browser. Electron serves no HTTP: its smoke checks the window
  over the Chrome DevTools Protocol instead (**Electron** below).
- **CI job `fixtures`** (`.github/workflows/fixtures.yml`, protected): on `pull_request` and push
  to `main` when `fixtures/reference/**`, `fixtures/verify-generated/**`, the verify skill runner or
  the web driver (`packages/cli/src/verify-skill/**`, `packages/cli/src/verify/**`) or the workflow
  changes, weekly and by hand (runner image drift). `discover` pairs each folder with its package manager (see [Discovery](#fixtures-outside-javascript)).
  `fixtures` runs one matrix job per folder with `fail-fast: false`, checkout without persisted
  credentials and pinned setup actions. JavaScript fixtures run `pnpm install --frozen-lockfile --ignore-scripts`
  with the network (pnpm's lockfile verification against its supply-chain policies runs there),
  then the smoke under `xvfb-run`. Python fixtures check the lock, install wheels with uv and run
  `node smoke.mjs` directly. Cargo fixtures (#853) are a folder with `Cargo.toml`, `Cargo.lock`
  and `rust-toolchain.toml`; `discover` refuses one whose toolchain file is not a single
  `[toolchain]` table with an exact `channel` (`X.Y.Z`) and `clippy` in `components` (no `path`),
  one with a legacy `rust-toolchain` file, and a `.cargo/` folder in it, or a `.cargo` folder or
  symlink under `fixtures/` or at the root, since rustup and Cargo would read those in place of
  the protected files. Its `Cargo.toml` must have a `[workspace]` table and no
  `package.workspace`: as its own workspace root, the build uses the `Cargo.lock` the audit
  checks, never one of a workspace above. The job sets
  up the toolchain with `actions-rust-lang/setup-rust-toolchain` pinned by the SHA the gate
  workflow's `cargo` row uses, `rust-src-dir` the fixture (so its
  `rustup show active-toolchain || rustup toolchain install` reads the fixture's
  `rust-toolchain.toml` and no override is set), no `toolchain` input, `cache: false`,
  `matcher: false`. In the fixture it exports a fresh `CARGO_HOME` and `CARGO_TARGET_DIR` under
  the runner's temp directory (no shared registry or cache, no `target/` of the pull request;
  the smoke finds the build through `CARGO_TARGET_DIR`), requires `rustc --version` to name the
  pinned channel and `cargo clippy` to be there, runs `cargo build --locked`, then
  `node smoke.mjs`. Go fixtures (#849) have a `go.mod` with a Go version and a `go.sum`,
  both regular files, and no nested Go module. Both jobs use the gate workflow's pinned
  `actions/setup-go` with the fixture's `go.mod`, no cache and an empty token. They disable
  workspaces, automatic toolchain switching and user Go configuration, and start with empty
  module and build caches under the runner's temp directory. The smoke step runs `go mod download -json`
  in the fixture, then `node smoke.mjs` with those same caches and `-mod=readonly` (no vendoring).
  Download can fill in a missing checksum or succeed without writing it. Before smoke, the step
  requires every downloaded module's archive and `go.mod` checksums in the original `go.sum`
  and compares both module files byte for byte with their pre-download copies.
  Composer fixtures (#855) have a `composer.json`, a `composer.lock` and a `.php-version` that names
  one release (`X.Y` or `X.Y.Z`), and no committed `vendor/`: Composer keeps a package such a folder
  claims to hold. A `config.vendor-dir` in `composer.json`, which would move that folder, is refused. Both jobs set PHP up with the gate workflow's pinned `shivammathur/setup-php`,
  the fixture's `.php-version`, `coverage: none`, an empty token and `fail-fast`, so a failed
  setup is red. The smoke step starts with an empty Composer home and cache under the runner's temp
  directory, requires `php` to be the release `.php-version` names, and runs `composer validate`,
  because an install only warns about a lock that does not match `composer.json`. Then it runs
  `composer install --no-interaction --no-progress --no-scripts --no-plugins` in the fixture and
  `node smoke.mjs`.
  Maven fixtures (#851) have a `pom.xml`, a `mvnw`, a `.mvn/wrapper/maven-wrapper.properties` with one
  `distributionSha256Sum` and nothing else in `.mvn/` (an extension or option there would change what
  runs), and a `.java-version` that names one JDK. `discover` refuses a nested `pom.xml` and a POM with
  modules, profiles, repositories or a `systemPath`, which the audit could not follow. The job sets the
  JDK up with the gate workflow's pinned `actions/setup-java` (`temurin`, the fixture's
  `.java-version`, an empty token, no `cache` input). The smoke step starts with an empty wrapper home
  and Maven repository under the runner's temp directory, requires `java` to be the version
  `.java-version` names, runs `./mvnw -B package -DskipTests` in the fixture, then `node smoke.mjs`.
  Gradle fixtures (#1237) have a `build.gradle`, a `settings.gradle`, a `gradlew`, a `.java-version` and in
  `gradle/` the wrapper's jar and properties and a `verification-metadata.xml`, and no other file that
  configures the build. `discover` compares the jar with the checksum Gradle publishes for it, because it
  runs before anything else is checked, requires one `distributionSha256Sum` and metadata that check
  every download and trust none without a checksum, and refuses a `build.gradle` that declares a dependency
  or applies a script. It does not look into `settings.gradle`, which can do both: the owner reviews it. The job sets the JDK up as for Maven, takes the Android SDK of the runner image, and
  runs `./gradlew --no-daemon assembleDebug` with an empty `GRADLE_USER_HOME`, then `node smoke.mjs`.
  All paths require exit 0 and `smoke ok: <name>` as the last line.
  **The generated skill (#375).** After the smoke the job's last step, `Generated verify skill`,
  installs the root workspace, runs `aletha verify lint` on the one `verify-*` folder of
  `fixtures/verify-generated/<name>/` (none: it says so and is green; two: red), installs the proof
  browser as `gate-exec` does, and runs `aletha verify drive` for every feature `verify list` prints
  as `verified`, one after the other because Vite's preview locks the checkout. It is green only
  when each command exits 0 and its last line is its own `ok` line; an empty feature list is red. A
  feature that is still a draft is named and not driven; a skill of drafts only gets `verify lint`
  and the doctor. A drive runs in the fixture's folder and drops the variables the smoke set for its
  temp folders, so for uv, Go and Cargo the step installs again there (`uv sync` into `.venv`,
  `go mod download`, `cargo build --locked`) with nothing but `HOME` and `PATH`, the environment a
  drive has; the pnpm and Composer installs and Maven's jar are in place already. For any other package manager it
  prints that the skill was linted and not driven, by name: add its install to the step's `case`.
  An Android app's skill is linted and not driven either: the job has no emulator.
  `tools/ci/fixtures-verify.test.mjs` runs the step with fakes.
  The job has 10 minutes. It runs PR code (the fixture's packages,
  `smoke.mjs` and the skill) and has nothing worth stealing: no secret, no cache, `contents: read` only, and no
  step gets the token. It is advisory, not a required check: a path-filtered workflow never
  reports on a PR that does not touch it, and a required check that never reports blocks the
  merge.
- **CI job `audit`** (`.github/workflows/fixtures.yml`, #266): one matrix job `audit (<name>)` per
  folder the `discover` job lists, with pinned actions and the same read-only permissions as
  `fixtures`, no shared cache; 10 minutes. JavaScript fixtures run
  `pnpm --dir "fixtures/reference/$FIXTURE" audit --audit-level high` against their own lockfile.
  Python fixtures run `uv audit --locked --no-build` including development dependencies. A finding,
  stale lockfile or service failure turns the Python job red. Cargo fixtures get no Rust toolchain:
  the job downloads cargo-audit 0.23.0's `x86_64-unknown-linux-musl` release and refuses it unless
  its sha256 is the pinned one, then runs `cargo-audit audit --file <fixture>/Cargo.lock --json`
  from a fresh folder under the runner's temp directory with its own empty `CARGO_HOME`. Outside
  the checkout, no `.cargo/audit.toml` or `deny.toml` of the pull request can ignore an advisory,
  and the advisory database is fetched fresh. A vulnerability is red with one line per advisory
  (id, crate, version, title); cargo-audit's warnings (unmaintained, unsound, yanked) are not. A
  run without a report (database or crates.io index unreachable, stale database, unreadable
  lockfile, any other exit without the JSON report) is red and says there is no finding.
  For Go, `go.sum` can include unused versions. Instead, the job installs
  `golang.org/x/vuln/cmd/govulncheck@v1.11.0` (requires Go 1.26 or later) in a fresh directory
  outside the checkout. It runs that binary with `-C <fixture> -scan=package ./... tool`:
  the packages the app and its declared tools import, including transitive dependencies, not
  just vulnerable functions the app calls. This can download modules but runs neither the app
  nor its tools. Read-only module mode ignores vendored code; the job refuses `replace` and
  `ignore` directives so a local replacement or excluded folder cannot escape the audit.
  Exit 3 reports findings. Other failures, including an unavailable scanner or database, and
  exit 0 without a clean report are red without claiming a finding.
  For Composer (#855), the job runs `composer audit --locked --abandoned=report --format=json` in the
  fixture with an empty Composer home and without scripts or plugins: every package of
  `composer.lock`, development ones included, checked against packagist.org's advisories; nothing is
  installed. An advisory is red with one line each (id, package, title); abandoned packages are not.
  Any other failure, and exit 0 without a report, is red and says there is no advisory. An advisory
  that does not apply is ignored in the fixture's protected `composer.json` (`config.audit.ignore`).
  Maven has no audit of its own (#851), so the job downloads OSV-Scanner 2.8.0's Linux binary, refuses
  it unless its sha256 is the pinned one, and runs `osv-scanner scan source --all-packages` on the
  `pom.xml` from a fresh folder with an empty config of its own, so no `osv-scanner.toml` of the pull
  request can ignore an advisory. The scanner resolves the POM as Maven does, with the versions its
  parent manages, and asks osv.dev about every compile, runtime and test dependency (77 packages for
  `spring`, the list `mvn dependency:list` prints). Maven's plugins are not covered. An advisory is
  red with one line each (id, package, version, summary); a failed scanner, a report without packages
  and a dependency without a resolved version are red and say there is no finding.
  Gradle has no audit either (#1237). `discover` refuses an app with a dependency, so there is nothing of
  its own to audit, and the job says that the Android Gradle plugin is not covered.
  Since #357 a second schedule,
  `cron: "27 5 * * 0,2-6"`, covers the six days the weekly one (`17 5 * * 1`) does not: the audits
  run daily, the smokes (`fixtures`, skipped on that cron by `github.event.schedule`) weekly as
  before. An npm advisory that does not apply is ignored in that fixture's protected
  `pnpm-workspace.yaml` (`auditConfig.ignoreGhsas`). The pnpm audit fails
  closed with an `::error::` line naming the fixture: a high or critical advisory (non-zero exit
  after pnpm's `Severity:` line) is red with the counts, pnpm's table above naming each package,
  advisory and GHSA link; a non-zero exit without `Severity:` (registry or audit endpoint
  unreachable: pnpm tries three times, up to about 4 minutes when the endpoint hangs, then prints
  `fetch failed`) is red and says there is no report, so no finding; exit 0 without a summary
  line is red. Advisory like `fixtures` and outside `main-red`: an agent PR that touches a fixture
  still sees a red `audit (<name>)` and `ship` stops on it (the merge path waits for every check),
  but only the owner can change what a fixture installs, and a fixture is never shipped, so its
  advisory must not stop the board. The daily runs show advisories published while no fixture
  changes, in the Actions tab only.
- **Proofs and the network.** CI re-runs a ticket's proofs in `gate-exec` without network and
  without a fixture install. So a fixture ticket's proofs check what needs only the root install:
  the lockfile against the manifest with
  `pnpm --dir fixtures/reference/<name> install --frozen-lockfile --lockfile-only --offline --config.trust-lockfile=true`
  (`trust-lockfile` skips the supply-chain re-verification, which needs registry metadata and
  fails offline with `ERR_PNPM_NO_OFFLINE_META`; the specifier check still runs), that the root
  workspace does not contain it, that of its files only the manifest, workspace file and lockfile
  are protected (so a fixture ticket ends with `awaiting human merge`), and that the smoke fails
  closed without an install. Install, build and smoke are proven by the `fixtures` job; the
  browser drives (`node .agents/skills/verify-aletha/scripts/drive.mjs reference-vite-react`,
  `… reference-next`) run locally after the fixture install and are recorded by their feature
  maps' `last_verified`.
- **Generated verify skills** (#372). `fixtures/verify-generated/<fixture>/verify-<app>/` holds what
  V-1's generator wrote for the reference fixture of that name, with its run records; the first is
  `fixtures/verify-generated/vite-react/verify-reference-app/`, generated again as a
  whole by #506 (a driver asserts a state its own action produced) and by #1172 (**List rows**
  below), by a fresh agent from step 1 (features `counter`, `todos` and `dark-mode`, all three
  verified). How one is produced: the fixture's tracked files are copied to a folder outside this
  repo and committed there as a fresh git repository, the copy gets its install and
  `aletha verify install`, and an agent follows the installed `create-verification-skill` to its
  end, reading only the copy and the generator, never the `verify-aletha` skill, whose `reference-*`
  drivers drive the same apps. The folder it wrote is then committed here byte for byte and never
  edited: where the generator's text leads wrong, the template under
  `packages/cli/src/verify-skill/template/create-verification-skill/` is fixed and the skill
  generated again. It sits beside the fixture, not inside (**No Aletha hints inside**), holds no
  protected name, and its maps' `covers` are relative to the fixture's root, so `gate:feature-map`
  and `gate:map-drift` do not read them. One exception to "never edited" (#770): when the template's
  Evidence section changes the commands it names (the `aletha evidence run` then
  `aletha evidence artifacts` pair of #766, kept only where the repository has
  `.aletha/policy.json`), the committed `SKILL.md` files take by hand the wording the template now
  gives their fixture, since no run record binds `SKILL.md`. `format` does not read them either
  (#506): `fixtures/verify-generated` is in `.prettierignore`, because the generator runs the
  formatter of the repository it works in, a fixture copy has none, and this repo's Prettier may not
  rewrite a cold run's output (a rewrite of `app.mjs`, a driver or a map would also make the run
  records stale). `lint` does not read them either (#521, owner's decision): a cold run in a fixture
  copy cannot see this repo's ESLint rules, and the Next.js skill of #521 held two
  `no-useless-assignment` findings that stayed as written. What judges them is `aletha verify lint`
  and their drives; `secrets` and `repo-files` read every file git would commit, these included;
  `dead-code`, `ratchet` and `boundaries` look only at `packages/` and `tools/`, `typecheck` only at
  `packages/`, and `skills`, `feature-map` and `map-drift` only at `.agents/skills/`.
  `aletha verify lint <folder> --require-verified` needs only the root install and is a ticket's
  proof in `gate-exec`. A drive
  (`aletha verify drive <feature> --skill <folder> --root fixtures/reference/<fixture>`) needs the
  fixture's install, its build where the stack has one, and the browser: it runs locally, where the
  committed run record is its evidence, and in the `fixtures` job, which has the install (#375,
  **CI job `fixtures`**), never in `gate-exec`.
- **Electron** (#168). `fixtures/reference/electron/` has no bundler and no build: `main.js` (ES
  module), `preload.cjs`, `index.html`, `renderer.js`, `styles.css`. The window runs with
  `contextIsolation: true`, `nodeIntegration: false` and `sandbox: true`, denies new windows,
  navigation and permission requests, and has a Content-Security-Policy; the page reaches the main
  process only through `window.app.version()` (preload, `ipcRenderer.invoke("app:version")`,
  answered only to the app's own page), its stack-only part.
  Browser code sits in `renderer.js`, so `lint` sees it as Node code: it takes `document` and
  `localStorage` from `globalThis`. Its 13 packages have no install script; Electron's binary is
  no package: `smoke.mjs` runs Electron's own installer when it is missing (the zip of the locked
  version from `github.com/electron/electron/releases`, checked against the `checksums.json` of
  the locked package, unpacked into `node_modules/electron/dist/`), so the download happens in the
  `fixtures` job's smoke step, and a failed download ends the smoke naming
  `pnpm --dir fixtures/reference/electron exec install-electron`. Its smoke serves no HTTP: it
  starts the app hidden (`--hidden`) with `--remote-debugging-port=0` and a temp profile, checks
  the reference behaviour and the IPC answer over the Chrome DevTools Protocol, quits through
  `window.close()` and checks with `ps` that no process of the app is left. No sandbox flag: the
  job's `sysctl kernel.apparmor_restrict_unprivileged_userns=0` step lets Chromium's namespace
  sandbox start on Ubuntu 24.04 and later. The driver `reference-electron` runs the smoke locally.
- **Generated verify skill: Electron** (#374, generated again by #508 and #1172).
  `fixtures/verify-generated/electron/verify-reference-app/` is what a fresh agent wrote, knowing
  nothing but the copy and the generator, by following the installed generator
  `create-verification-skill` (after #1172) for a scratch copy of `fixtures/reference/electron/`
  (tracked files only, `git init`, the fixture's install and Electron's binary); it is committed
  byte for byte. No driver starts an Electron app, so the skill starts it itself: `launch` runs
  the package's own script through `ctx.start`,
  `pnpm run start --hidden --remote-debugging-port=0 --user-data-dir=<a temp folder of the run>`
  (on Linux under `xvfb-run -a`, because a run's environment holds no `DISPLAY`), waits for
  `DevTools listening on ws://127.0.0.1:<port>/…` and resolves to `http://127.0.0.1:<port>`, so it
  binds no fixed port and the runner owns the process. Every driver begins with
  `aletha drive web attach <that address> --session <the run's session>` and then uses the
  ordinary `drive web` actions; the runner stops the app and closes the session. Its `doctor`
  refuses a missing install, an install of another lockfile and a missing Electron binary
  (`node_modules/electron/path.txt` and the executable it names) and names
  `pnpm exec install-electron`. Four features are mapped, each with a recorded passing run:
  `counter` (it starts over after a `reload`), `todos`, `dark-mode` (the colours of `html` read
  with `style`, kept across a `reload`) and `electron-version` (the stack's own: the page shows
  what the main process answers to `window.app.version()` over IPC, compared with the version of
  the installed `electron` package). The setting kept across a new start of the app stays out of
  reach: a driver cannot start the app a second time, and the map says so. What the generator
  needed for this stack is `references/electron.md`, from `@aletha/verify-electron` (#882): the
  two switches and the ready line, `attach` in place of `open`, that closing a session leaves the
  app running and the runner's stop ends it (a passing transcript ends with
  `exited with signal SIGTERM` and `exit 1` in the stop block), the hidden window, the binary
  check in `doctor` (started without it, Electron's launcher downloads it), what `reload` and
  `style` do on an attached app (#504), the virtual display on Linux, and what is not driven (the
  main process, native menus and dialogs, a second window). The skill has the same name as the two
  web ones; its session and screenshot folder
  `.aletha/.cache/drive/verify-reference-app-<feature>-<8 hex>/` carry a hash of the skill folder
  and root (#514), so they are its own. To drive it here:
  `pnpm --dir fixtures/reference/electron install --frozen-lockfile --ignore-scripts`, then
  `pnpm --dir fixtures/reference/electron exec install-electron` (about 120 MB once), then
  `node packages/cli/src/bin.ts verify drive <feature> --skill fixtures/verify-generated/electron/verify-reference-app --root fixtures/reference/electron`.
  The drives need that install and the binary, so they run locally and the committed run records
  are their evidence; the gate only lints the folder and its records
  (`verify lint --require-verified`). The recorded drives ran on macOS; the `fixtures` job drives the
  skill on Linux under `xvfb-run`. There nothing draws a window that is not shown, and a screenshot
  waited for a drawn frame until it timed out; `attach` keeps a screencast running, which makes
  Chromium draw it (#1250).
- **Angular** (#812). `fixtures/reference/angular/` is the app built with Angular 22.3
  (`@angular/core` 22.3.2, `@angular/build` and `@angular/cli` 22.3.0, TypeScript 6.0): standalone
  components with signals, no zone.js (`provideZonelessChangeDetection()`), no router, no SSR, no
  tests. Its stack-only part is in its components: the root component's template is the external
  file `src/app/app.component.html` (Prettier formats it with its `angular` parser, which it picks
  only for `*.component.html`), the todo list is a child component with an inline `template:`,
  the control flow is `@if`/`@for`, the counter's label a `computed()`, and the dark-mode setting
  is written in an `effect()`. Its browser code is TypeScript in `.ts` files, which root ESLint
  does not lint (it lints `.ts` only under `packages/` and at the root), so `lint` sees only
  `smoke.mjs`. **It needs the owner on more files than the others:** besides the manifest,
  workspace file and lockfile, its `tsconfig.json` is a protected name (`**/tsconfig*.json`);
  `angular.json`, the sources and `smoke.mjs` stay agent paths. The Angular CLI refuses to start
  on Node.js older than 22.22.3 or 24.15.0. `angular.json` turns off analytics
  (`cli.analytics: false`) and the build cache (`cli.cache.enabled: false`, so no
  `.angular/cache/`, which the root `.gitignore` and `.prettierignore` do not skip), and
  `smoke.mjs` sets `NG_CLI_ANALYTICS=false` for every `ng` process; the build writes only under
  `dist/` (`dist/browser/` holds the app). The `reference-angular` driver runs `ng build` with a
  network recorder preloaded and checks that it opened no connection beyond the loopback
  interface and left nothing new for git. Its lockfile holds 378 packages over all platforms
  (232 install on macOS). Four have an install script: `esbuild` (`postinstall`, which checks
  the binary of its optional platform package), `lmdb`, `msgpackr-extract` and `@parcel/watcher`
  (`install`, each with a `binding.gyp`, falling back to a native build only where no prebuilt
  binary fits); the workspace file sets `allowBuilds` to `false` for all four, because pnpm 11
  stops a plain `pnpm install` with `ERR_PNPM_IGNORED_BUILDS` until each is decided, and the build
  succeeds after `install --frozen-lockfile --ignore-scripts`. Angular has no preview server, so
  its smoke builds with `ng build` and serves `dist/browser/` from a `node:http` server on
  `127.0.0.1` at a free port; the build and smoke took about 1.3 s on macOS, well within the
  60 s timeout.
- **Generated verify skill: Angular** (#820).
  `fixtures/verify-generated/angular/verify-reference-app/` holds the recorded Chromium drives
  for `counter`, `dark-mode` and `todos`. The generator found the build and launch recipe in
  `angular.json`, the package scripts and `smoke.mjs`, without an Angular reference. The skill
  serves `dist/browser/` on `127.0.0.1` at a free port. Its doctor refuses a missing install,
  a missing index or bundle, and a build older than the sources, build configuration, manifest
  or lockfile. To drive it here with Node 24.15 or later in the 24 series:
  `pnpm --dir fixtures/reference/angular install --frozen-lockfile --ignore-scripts`, then
  `NG_CLI_ANALYTICS=false pnpm --dir fixtures/reference/angular run build`, then
  `node packages/cli/src/bin.ts verify drive <feature> --skill fixtures/verify-generated/angular/verify-reference-app --root fixtures/reference/angular`.
  The drives run locally and in the `fixtures` job (#375).
- **Vue** (#827). `fixtures/reference/vue/` uses Vue 3.5.47, Vite 8.4.2 and `@vitejs/plugin-vue`
  6.1.1. Its two single-file components use JavaScript in `<script setup>`: `src/App.vue` derives
  the counter label with `computed` and uses `watch` only to write to `localStorage` and toggle
  the page's `dark` class. `src/TodoList.vue` owns the form and list. Root ESLint sees `src/main.js`,
  `vite.config.js` and `smoke.mjs`, not the `.vue` files. Only the manifest, workspace file and
  lockfile need the owner. Of the 62 packages in its lockfile (36 installed on macOS arm64), none
  has a `preinstall`, `install` or `postinstall` script or a `binding.gyp` at its root. The native
  parts are optional platform packages, so `install --frozen-lockfile --ignore-scripts` leaves
  nothing unbuilt. The smoke uses `vite preview` as for Vite/React; `reference-vue` drives the
  production build, including both ways to add a todo and the dark-mode setting across a reload.
- **Generated verify skill: Vue** (#832).
  `fixtures/verify-generated/vue/verify-reference-app/` records three Chromium drives: `counter`,
  `todos` and `dark-mode`. The generator's `references/vue.md` explains why the doctor's
  repair command disables pnpm's optimistic repeat install: otherwise a missing Vue link
  can stay missing. The skill starts `vite preview` on a free loopback port and reads the URL
  from Vite's `Local:` line. Run one drive at a time: Vite locks the checkout even when the
  ports differ. To run a drive locally:
  `pnpm --dir fixtures/reference/vue install --frozen-lockfile --ignore-scripts`, then
  `pnpm --dir fixtures/reference/vue run build`, then
  `node packages/cli/src/bin.ts verify drive <feature> --skill fixtures/verify-generated/vue/verify-reference-app --root fixtures/reference/vue`.
  The `fixtures` job runs them too (#375).
- **Solid** (#841). `fixtures/reference/solid/` is the app built with Solid 1.9 (`solid-js`
  1.9.20) and Vite (`vite` 8.4.2, `vite-plugin-solid` 2.11.17), no SolidStart. Solid 1, not 2:
  the stable `vite-plugin-solid` peers on `solid-js` `^1.7.2` (its Solid 2 line is `3.0.0-next`).
  Its shape is the Vite/React fixture's: `index.html`, `vite.config.js`, browser code and JSX in
  `src/App.jsx` and `src/index.jsx`, the same `smoke.mjs` (`vite build`, then
  `vite preview --strictPort`; about 1.4 s on macOS), so `lint` sees only `smoke.mjs` and
  `vite.config.js`, and only the manifest, workspace file and lockfile need the owner. Its
  stack-only part is fine-grained reactivity: the counter's label is a `createMemo`, the todo
  list renders with `<For>` and the alert with `<Show>`, and the dark-mode setting is written to
  `localStorage` and the page's `dark` class in a `createEffect` that does only work outside
  Solid's state, so the app passes the `solid` preset (`aletha/no-derived-create-effect`). Its
  lockfile holds 101 packages over all platforms (75 install on macOS), none with a
  `preinstall`, `install` or `postinstall` script or a `binding.gyp` at its root:
  `vite-plugin-solid` brings Babel (`@babel/core`, `babel-preset-solid`) as plain JavaScript,
  and the native parts (rolldown, lightningcss, fsevents on macOS) are optional platform
  packages. So its workspace file sets no `allowBuilds`, and
  `install --frozen-lockfile --ignore-scripts` leaves nothing unbuilt. The `reference-solid`
  driver drives the build like `reference-vite-react` and, like `reference-angular`, the dark
  mode over a `reload`.
- **Generated verify skill: Solid** (#843).
  `fixtures/verify-generated/solid/verify-reference-app/` holds the recorded Chromium drives for
  `counter`, `todos` and `dark-mode`. The installed generator needed no Solid reference. The
  skill serves the build with `vite preview` on `127.0.0.1` at a free port and reads the URL
  from the `Local:` line. Run one drive at a time: Vite can refuse a second preview of the same
  checkout even on a different port. To drive it here:
  `pnpm --dir fixtures/reference/solid install --frozen-lockfile --ignore-scripts`, then
  `pnpm --dir fixtures/reference/solid run build`, then
  `node packages/cli/src/bin.ts verify drive <feature> --skill fixtures/verify-generated/solid/verify-reference-app --root fixtures/reference/solid`.
  The drives run locally and in the `fixtures` job (#375).
- **HTTP API** (#1230). `fixtures/reference/http-api/` is no page but the `Aletha reference API`: todos
  over HTTP in a SQLite file, on `node:http` and `node:sqlite` alone (`server.mjs`, `store.mjs`). It has
  no dependency, so its lockfile is empty and nothing is installed or built. `REFERENCE_DB` names the
  database, which the app creates and seeds; `PORT` defaults to a free port, printed in the ready line.
  Its smoke creates a todo, sees an empty title refused, and reads the todo back over HTTP and, after a
  SIGTERM, from the file. The `reference-http-api` driver also runs a copy whose handler answers `201`
  without storing: only `aletha drive db` finds that. Without an install, its smoke and that driver run
  in `gate-exec` as well.
- **Command line** (#1230). `fixtures/reference/cli-tui/` is the `Aletha reference CLI`, the command
  `todo` on Node builtins alone: `add`, `list`, `rm` with a yes/no question, and `ui`, a full-screen list
  moved with the arrow keys (`todo.mjs`, `store.mjs`, `ui.mjs`). `TODO_FILE` names the file that holds the
  todos. No clock, no randomness, and no state only a colour shows. Its smoke goes through all four with
  piped input; the `reference-cli-tui` driver uses a terminal (`aletha drive tty`).
- **Generated verify skills: HTTP API and command line** (#1230).
  `fixtures/verify-generated/http-api/verify-reference-api/` records `health-check`, `keep-todos`,
  `refused-requests` and `restart-persistence`, driven with `aletha drive http` and `aletha drive db`;
  `fixtures/verify-generated/cli-tui/verify-reference-cli/` records `keep-a-list`, `remove-a-todo` and
  `tick-off-full-screen`, whose `launch` resolves to `url: null`. Each is the second cold run with the
  generator's `references/http.md` and `references/tty.md`; what the first had to guess went into those
  files and `SKILL.md` before (what `ctx.run` resolves to, that two drives of one feature never run at the
  same time, a command's `bin` entry, broken JSON, pnpm installing before a script). Against the copy that
  answers without storing, `keep-todos` fails. To drive one here, with nothing to install:
  `node packages/cli/src/bin.ts verify drive <feature> --skill fixtures/verify-generated/http-api/verify-reference-api --root fixtures/reference/http-api`,
  and the same with `cli-tui` and `verify-reference-cli`. The `fixtures` job drives all seven features on
  Linux too (#375); it finds the skills by the fixture's folder.
- **Generated verify skill: Python** (#818, generated again by #1172).
  `fixtures/verify-generated/python-web/verify-reference-app/` records four Chromium drives:
  `counter`, `todos`, `dark-mode` and the stack's `health`, which opens `/api/health` and compares
  the one JSON line the browser shows, so FastAPI's `{"detail":"Not Found"}` fails it. A cold run
  of the generator without a Python reference left `health` out as an API rather than the page,
  and its `doctor` reported a missing `uv` as an outdated environment. The generator's
  `references/python.md`, which `SKILL.md` names for a root with a `pyproject.toml`, covers the uv
  install, a `doctor` that reads the exit of the install's `--check`, a launch of the
  environment's interpreter instead of a syncing `uv run`, uvicorn's ready line, a route the
  server answers by itself as a feature, and since #1172 the environment another tool manages,
  measured with Poetry. The committed skill's `doctor` finds `uv` on the `PATH`, checks
  `.venv/bin/python` and `.venv/bin/uvicorn`, and runs
  `uv sync --frozen --no-install-workspace --no-build --check`; `launch` starts
  `.venv/bin/python -B -m uvicorn` on a free loopback port and reads the URL from Uvicorn's ready
  line. To drive it here, copy the fixture's tracked files to `<copy>`, run
  `uv sync --frozen --no-install-workspace --no-build` there, then
  `node packages/cli/src/bin.ts verify drive <feature> --skill fixtures/verify-generated/python-web/verify-reference-app --root <copy>`.
  The drives run locally and in the `fixtures` job (#375).
- **Generated verify skills: Go, Rust and PHP** (#848, #852, #854).
  `fixtures/verify-generated/go-web/verify-reference-app/`, `…/rust-web/verify-reference-app/` and
  `…/php-web/verify-reference-app/` each record four drives: the counter, the todos and the dark
  mode in Chromium, and the stack's `health` with Node's `fetch`, which reads status, content type
  and body and sees a `POST` refused with 405. A cold run on each stack found the launch, the
  ready line and the route from the repository and the generator as it was after #1172, so there
  is no Go, Rust or PHP reference file. Each skill launches what the fixture's `smoke.mjs`
  launches, on a free loopback port: `go run -mod=readonly ./cmd/web -addr 127.0.0.1:0`,
  `cargo run --locked --quiet -p reference-web` and `php -S 127.0.0.1:0 -t public`. `go run`
  starts the server as a child; the runner stops both, since it signals the process group. The
  doctors only read: Go's lists the packages with `GOPROXY=off`, so a missing module is reported
  and not downloaded; Rust's compares the build's stamp `target/debug/reference-web.d` with the
  sources and checks the toolchain and crates offline; PHP's compares Composer's
  `vendor/composer/installed.json` with `composer.lock`. On fresh copies, the todo drive fails
  without the page's guard against empty todos and `health` fails without the route. To drive one,
  copy the fixture's tracked files to `<copy>`, run its install there (`go mod download`,
  `cargo build --locked` or `composer install --no-scripts`), then
  `node packages/cli/src/bin.ts verify drive <feature> --skill fixtures/verify-generated/<fixture>/verify-reference-app --root <copy>`.
  The drives run locally and in the `fixtures` job (#375).
- **Generated verify skill: Spring** (#850).
  `fixtures/verify-generated/spring/verify-reference-app/` records four drives: the counter, the
  todos and the dark mode in Chromium, and the stack's `health` with Node's `fetch`, which compares
  status, content type and body. A first cold run without a Spring reference found the launch, the
  two log lines and the route from the repository and the generator as it was; it also measured what
  the text did not say: a removed resource stays in the jar without `clean`, macOS has a `java`
  without a JDK, and Tomcat leaves temp folders of a killed server. Both runs' results are
  `references/spring.md` (#1148); the committed skill comes from a second cold run with it. The guard in the reference's `doctor`
  for a missing build input was taken over from that skill afterwards.
  `launch` starts the jar, `java -jar target/reference-app.jar`, on `127.0.0.1` at port 0 with a temp
  folder of the run, reads the port from Tomcat's line and waits for `Started ReferenceApplication`.
  The `doctor` only reads: `java -version`, the jar, and whether a file below `src/` or `.mvn/`,
  `pom.xml` or `mvnw` is newer. On fresh copies, the todo drive fails without the page's guard
  against empty todos and `health` fails without the route. To drive it here, copy the fixture's
  tracked files to `<copy>`, run `./mvnw -B clean package -DskipTests` there, then
  `node packages/cli/src/bin.ts verify drive <feature> --skill fixtures/verify-generated/spring/verify-reference-app --root <copy>`.
  The drives run locally and in the `fixtures` job (#375).
- **List rows** (#1172). The generator's `references/web.md` gives a function that reads every row
  of a list and fails on a line it cannot read. The skills that read rows with the pattern before
  it, which skipped a row with a state, a name or only children, were generated again from step 1:
  Vite/React, Next.js, Electron and Python. Angular, Solid and Vue compare every `listitem` line.

## Fixtures outside JavaScript

**One native project per fixture** (#813). Keep the language's manifest and lockfile, not a
`package.json` wrapper, pnpm workspace or empty pnpm lockfile. A wrapper would make `aletha init`
detect JavaScript and plan an ESLint step, and would send the app through pnpm-only CI before
its toolchain was installed. Browser assets and the Node smoke need no npm dependencies. The
root workspace still contains only `packages/*`. No agent hints belong in the app.

- **Discovery.** `fixtures.yml` checks out `fixtures/reference/*/package.json` and
  `fixtures/reference/*/pyproject.toml` with their lockfiles and the pnpm workspace file.
  A lower-case kebab-case folder must hold one complete set: `package.json`, `pnpm-workspace.yaml`
  and `pnpm-lock.yaml` select pnpm; `pyproject.toml` and `uv.lock` select uv. Mixed, incomplete
  or missing sets fail discovery. Discovery reads all fixture folders from Git's index, so even
  removing both Python project files cannot hide an app from the sparse checkout's checks.
  Symlinks and submodules are refused under `fixtures/reference/`. Both matrices use the same list.
  Each subsequent stack adds its own manifest and installer together.
- **Ownership.** Add each stack's manifest and lockfile patterns to `.aletha/policy.json` and
  regenerate `.github/CODEOWNERS` with `node tools/gate/checks/codeowners.mjs --write`. For uv
  these are `fixtures/reference/*/pyproject.toml` and `fixtures/reference/*/uv.lock`. They decide
  what is installed. The rest of `python-web`, including `.python-version`, `mypy.ini`,
  `.importlinter`, sources and smoke, stays on agent paths.
- **Smoke.** Run `node smoke.mjs` directly in the fixture after the native install. Same Node
  builtins, loopback, free port, HTML title, stack-specific check, bounded shutdown and final
  `smoke ok: ` followed by the folder name as for JavaScript. No build for `python-web`:
  FastAPI serves static files and `GET /api/health` returns `{"ok":true}`. The smoke runs the
  environment's Python directly, reads the address from Uvicorn's ready line and waits for its
  single worker to exit. No implicit sync or browser.
- **Clean replay versus install.** Offline `gate-exec` can check workspace exclusion, ownership,
  absence of agent files, the driver contract, the gate rows `init` generates from the native
  files and failure without prerequisites. It cannot verify `uv.lock` against `pyproject.toml`,
  install or run Python. The networked, read-only `fixtures (python-web)` job checks
  `uv lock --check --no-build` first because `--frozen` alone accepts a stale lockfile. It runs
  `uv sync --frozen --no-install-workspace --no-build` and checks the smoke's exit and last line.
  Setup probes Python outside the checkout. Install and smoke share a fresh `UV_PROJECT_ENVIRONMENT`
  under the runner's temp directory, never a `.venv` supplied by the pull request. No workspace
  builds, source builds, credentials or shared cache.
- **Audit.** `audit (python-web)` runs `uv audit --locked --no-build` in the fixture with the
  same isolation and its own fresh environment path. The default covers all dependency groups,
  including `dev`. Each later stack names its native audit or explicitly excludes the fixture by name.

**Rust** (#846). `fixtures/reference/rust-web/` is a Cargo workspace of two crates, axum 0.8.9 on
tokio 1.54.2 (each pinned with `=`, 42 packages in `Cargo.lock`), Rust 1.96.1 with clippy in
`rust-toolchain.toml`. `reference-web` holds the routes and compiles `index.html`, `app.js` and
`styles.css` into the binary (`include_str!`), so no other path is served; `GET /api/health`
answers `{"ok":true}` from `reference-domain`, which has no dependency and also holds the todo
rule as a tested mirror of the page's (`app.js` enforces it; the server keeps no todos). That
workspace is the boundary: an axum import in `reference-domain` does not
compile. `deny.toml` allows the licences of the locked crates (Apache-2.0, BSD-3-Clause, MIT,
Unicode-3.0), denies yanked crates, duplicate versions, wildcards and unknown sources. The sources
hold no comment, because the Rust preset's `rust/no-comments` rule counts each one. The owner
reviews every `Cargo.toml` at any depth of a fixture, its `Cargo.lock`, its `rust-toolchain.toml`
and a legacy `rust-toolchain` (rustup reads that one first), and any `.cargo/` folder under
`fixtures/` (Cargo reads its config from the fixture and every folder above it: aliases can
replace `cargo clippy` and `cargo deny`, and it names the rustc wrapper and source replacement)
(`.aletha/policy.json`); `deny.toml`, sources and `smoke.mjs` stay agent
paths. The app binds `127.0.0.1:0` and prints `reference-web listening on <address>`. The smoke
needs `cargo build --locked` first (it reads `CARGO_TARGET_DIR`, default `target/`, which the
fixture's `.gitignore` names), then starts `cargo run --locked --quiet -p reference-web`, which
replaces itself with the server, so its child is the server. Build with `CARGO_TARGET_DIR` outside
this checkout: the root `format` and `lint` would read a `target/` inside it. The
`reference-rust-web` driver drives the page and `/api/health` in Chromium, then runs `init` in a
fresh copy, makes the baseline and shows `cargo-test`, `ratchet-exec` (clippy through
clippy-sarif) and `cargo-deny` green, then `ratchet-exec` red on a function with five parameters
and `cargo-test` red on the axum import ([feature map](../../.agents/skills/verify-aletha/features/reference-rust-web.md)).
Besides the toolchain it needs `cargo-deny` and `clippy-sarif`, which no file of the repository
pins (`cargo install --locked cargo-deny@0.20.2 clippy-sarif@0.8.0` ran the recorded drive), and
the network for cargo-deny's advisory database.

**Go** (#844). `fixtures/reference/go-web/` is one Go module, `example.com/reference-app`, on Go
1.27.5 and the standard library alone. `internal/web` holds the `net/http` routes and embeds
`index.html`, `app.js` and `styles.css` in the binary, so no other path is served;
`GET /api/health` answers `{"ok":true}` from `internal/domain`, which also holds the todo rule as a
tested mirror of the page's (`app.js` enforces it; the server keeps no todos). golangci-lint 2.16.0
is a `tool` of the module, as the Go preset installs it, so `go.mod` and `go.sum` list its whole
tree. The boundary is the depguard rule `domain` in `.golangci.yml`: `internal/domain` imports
neither `net/http` nor `internal/web`. The owner reviews `go.mod` and `go.sum`; `.golangci.yml`,
sources and `smoke.mjs` stay agent paths. The install is `go mod download`; there is no build step,
because the smoke starts `go run -mod=readonly ./cmd/web -addr 127.0.0.1:0` and reads
`reference-web listening on <address>`. `go run` starts the server as its child and does not pass
SIGTERM on, so the smoke gives both a process group of their own and signals the group. The
`reference-go-web` driver drives the page and `/api/health` in Chromium, then runs `init` in a fresh
copy, makes the baseline and shows `go-test`, `ratchet` and `depguard` green, then `ratchet` red on a
function with five parameters and `depguard` red on a `net/http` import in `internal/domain`
([feature map](../../.agents/skills/verify-aletha/features/reference-go-web.md)).

**PHP** (#847). `fixtures/reference/php-web/` is a Symfony 8.2 app on PHP 8.5: FrameworkBundle,
TwigBundle and YAML (exact versions, 30 packages in `composer.lock` and 82 for development). It is
Symfony's skeleton without `symfony/flex` and `symfony/runtime`, both Composer plugins, because
the CI install runs no plugin; `public/index.php` creates the kernel itself. Symfony, not Laravel,
because its skeleton needs no Node toolchain. A controller renders `/` with Twig, PHP's built-in
server hands out `public/app.js` and `public/styles.css`, and `GET /api/health` answers
`{"ok":true}` from `App\Domain`, which also holds the todo rule as a tested mirror of the page's.
`deptrac.yaml` keeps `App\Domain` from `App\Controller` and from Symfony and Twig; `psalm.xml`
runs Psalm at level 1. The owner reviews `composer.json` and `composer.lock`; `.php-version`,
`psalm.xml`, `deptrac.yaml`, sources and `smoke.mjs` stay agent paths. The install is
`composer install --no-scripts`. The smoke starts `php -S 127.0.0.1:0 -t public` and reads the
port PHP took from its line `PHP 8.5.8 Development Server (http://127.0.0.1:<port>) started`, one
process. The app runs in Symfony's `dev` environment, so a change is live at the next request; the
first request writes `var/`, `config/reference.php` and `config/schema.json`, which the fixture's
`.gitignore` names. Install it in a scratch copy: the root `format` and `lint` would read
`vendor/` and `var/` inside this checkout. The `reference-php-web` driver drives the page and
`/api/health` in Chromium, then runs `init` in a fresh copy that holds what Symfony wrote, makes the baseline and shows
`phpunit`, `ratchet`, `ratchet-exec` (PHPMD and Psalm) and `deptrac` green, then `ratchet-exec`
red on a method with five parameters and on a wrong return type, and `deptrac` red on a controller
and a Symfony reference in `App\Domain` ([feature
map](../../.agents/skills/verify-aletha/features/reference-php-web.md)). For the ratchet to judge
the app alone, Aletha's own PHP rules skip Composer's `vendor/` at the root and what Symfony writes
(`var/`, `config/reference.php`, #1234), as PHPMD does.

**Java** (#845). `fixtures/reference/spring/` is a Spring Boot 4.2.1 app on JDK 21 (`.java-version`),
one Maven module built through a wrapper (`mvnw`, 3.3.4) that commits no jar: it downloads Maven
3.9.16 and checks it against `distributionSha256Sum`. `spring-boot-starter-parent` manages every
version but ArchUnit's; Maven has no lockfile. Spring serves `index.html`, `app.js` and `styles.css`
from the jar and nothing else, and `GET /api/health` answers `{"ok":true}` from a `@RestController`
over `…domain`, which also holds the todo rule as a tested mirror of the page's (`app.js` enforces it;
the server keeps no todos). The boundary is the ArchUnit test `BoundaryTest`: `…domain` depends
neither on `…web` nor on Spring. Java's boundaries are such a test, run by `maven-verify`, not a row
of their own. The sources hold no comment, because `java/no-comments` counts each one. The owner
reviews `pom.xml`, `mvnw` and everything in `.mvn/`; `.java-version`, sources and `smoke.mjs` stay
agent paths. The build is `./mvnw -B package -DskipTests`; the smoke never builds. It starts
`java -jar target/reference-app.jar --server.port=0 --server.address=127.0.0.1`, one process, reads the
port from Spring Boot's line `Tomcat started on port <port> (http)` and waits for
`Started ReferenceApplication in`. Build it in a scratch copy: the root `format` and `lint` would read
`target/` inside this checkout. The `reference-spring` driver drives the page and `/api/health` in
Chromium, then runs `init` in a fresh copy, makes the baseline and shows `maven-verify`, `ratchet` and
`ratchet-exec` (Checkstyle and SpotBugs) green, then `ratchet-exec` red on a method with five
parameters and on an ignored return value, and `maven-verify` red on a use of `…web` in `…domain`
([feature map](../../.agents/skills/verify-aletha/features/reference-spring.md)).

**Local verification.** In a scratch copy, run the install above in
`fixtures/reference/python-web/`, then `node smoke.mjs`. From the copy root run
`node .agents/skills/verify-aletha/scripts/drive.mjs reference-python-web` with Chromium
installed. The driver checks the live app through `aletha drive web`, including dark mode over
a reload, then initializes a fresh copy and runs the generated gate against a clean baseline
and individual regressions. The [feature map](../../.agents/skills/verify-aletha/features/reference-python-web.md)
describes the assertions. Record the full local run separately from offline proof replay.

**Android** (#1237). `fixtures/reference/mobile/` is one Gradle module in plain Java, without Kotlin,
AndroidX or any other library: Android Gradle plugin 9.5.3, Gradle 9.9.4, JDK 21, `compileSdk` 36,
`minSdk` 26. One activity shows the counter, the todos and the dark mode of the other fixtures; the
setting is kept in `SharedPreferences`, count and todos live as long as the app. The APK has 42 KB.
`gradle/verification-metadata.xml` holds a sha256 for every file Gradle downloads, for Linux and macOS,
and is the lock: a version that is not in it does not build. After a change of the plugin's version write
it again in a copy with `./gradlew --write-verification-metadata sha256 assembleDebug`, and add the
`aapt2` of the other system by hand, since Gradle fetches only its own. Gradle refuses an old wrapper,
too: its jar has a checksum in `fixtures.yml`.
The owner reviews `*.gradle`, `gradlew` and `gradle/**` (`.aletha/policy.json`); sources, layout and
`smoke.mjs` stay agent paths. The smoke needs the built APK and no device: it reads the application id,
the start activity and the texts out of it with the SDK's `aapt2`. Built and driven on macOS arm64 on
2026-12-22: 70 seconds from an empty Gradle home, 25 for a second build.
`fixtures/verify-generated/mobile/verify-reference-app/` is the skill for it, with three features recorded
on an emulator. It was written by hand along `create-verification-skill` and its `references/mobile.md`,
not by an agent that knew nothing of Aletha, as the other fixtures' skills were. `reference-mobile` runs
its doctor and drives all three ([Mobile](drive.md#mobile) has the set-up).
