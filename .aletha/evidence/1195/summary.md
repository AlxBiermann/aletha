## Summary

This batch closes seven tickets (#844, #847, #848, #852, #854, #855, #1172): Go and PHP get a small reference app with their preset active, Go, Rust and PHP get the verify skill a fresh agent wrote with the generator, and the `fixtures` workflow runs and audits PHP. The generator now reads every row of a list and knows Poetry environments. The [installed runs](https://github.com/AlxBiermann/aletha/issues/1195#issuecomment-7929522392) show both apps in Chromium, green preset rows and every planned regression red. The CI jobs `fixtures (go-web)`, `audit (go-web)`, `fixtures (php-web)` and `audit (php-web)` run for the first time on this PR. The orchestrator checks that all four are green before approving.

## Changes

- #844: `node .agents/skills/verify-aletha/scripts/drive.mjs reference-go-web` drives a `net/http` app, then runs `aletha init` in a copy. `go-test`, `ratchet` and `depguard` are green. Five parameters turn `ratchet` red, an import of `net/http` in `internal/domain` turns `depguard` red.
- #847: `drive.mjs reference-php-web` does the same for a Symfony 8.2 app served by `php -S`. `phpunit`, `ratchet`, `ratchet-exec` (PHPMD and Psalm) and `deptrac` are green, then red on five parameters, a wrong return type, and a controller or Symfony reference in `App\Domain`.
- #847: Aletha's own PHP rules now skip Composer's `vendor/` at the root, as the PHPMD step does. Without that, the first baseline of the fixture counted 82877 findings in installed packages. A `vendor/` below the root is still judged.
- #848, #852, #854: the generated skills for `go-web`, `rust-web` and `php-web` each hold four recorded passes (`counter`, `todos`, `dark-mode`, `health`). On fresh copies `todos` fails without the page's guard against empty todos and `health` fails without the route.
- #855: `fixtures.yml` finds a Composer project, sets PHP up with the gate workflow's pinned action, checks the lock, installs without scripts or plugins and runs the smoke. `audit (php-web)` runs `composer audit` on the lockfile. A committed `vendor/`, a `config.vendor-dir`, a stale lock and an audit without a report are red.
- #1172: `references/web.md` gives drivers a function that returns every list row, also one with a state, a name or only children, and fails on a line it cannot read. The skills with the old pattern (Vite/React, Next.js, Electron, Python) are generated again from step 1.
- #1172: `references/python.md` launches the interpreter the environment's own tool names, measured with Poetry 2.5.3.
- You now also review `go.mod`, `go.sum`, `composer.json` and `composer.lock` of every reference fixture (`.aletha/policy.json`, `.github/CODEOWNERS`).

## After merge

none

## Risks and deviations

- No stack got a reference file of its own: the cold runs on Go, Rust and PHP found launch, ready line and `health` with the generator as #1172 leaves it. The PHP skill is the second cold run. The first showed that Symfony also writes `config/schema.json`, which the fixture's `.gitignore` now names.
- The proof criteria changed after start: P14 is new (the four skills generated again), and P18 runs in a copy with a git repository, because without one the check fails before it reads the workflow.
- The ticket wanted this summary to link those four CI jobs. They cannot run before the PR exists, so their links come as a comment on the PR.
- Scope grew by the PHP rules with their test, fixtures, driver, map and doc, and by the four regenerated skills.
- The PHP driver reads the port PHP prints for `127.0.0.1:0` instead of picking one, and the PHPMD and Psalm row is `ratchet-exec`; #847 was written before that row was split from `ratchet`.
- The PHP app has neither `symfony/flex` nor `symfony/runtime`: both are Composer plugins, which the CI install does not run.
- Symfony's generated `var/` and `config/reference.php` still count in the PHP ratchet of a real Symfony repository. #1234 covers that; the driver leaves both out of its copy.
- `go.sum` lists golangci-lint's whole tree, since it is the module's tool, so an advisory in it can turn `audit (go-web)` red. That job is advisory.
- Each cold agent was a new `omp -p` session in its scratch copy with the same brief. The Next.js agent wrote four log files to `/tmp` and deleted them. A check of the Rust agent made `rustup` install Rust 1.85.0, which it removed again. That agent also saw its `doctor` call a fresh build outdated once in about 40 builds, without finding the cause.
- The drives of the generated skills run only locally. CI checks their run records.

## Untested until merge

none
