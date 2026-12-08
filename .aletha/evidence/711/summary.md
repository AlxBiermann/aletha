## Summary

The ticket asked the generated pull-request workflow to set up the PHP version of a Composer repository and install its dependencies without Composer scripts or plugins. With `aletha gate workflow --root <dir>`, a root with `composer.json` now gets one pinned `shivammathur/setup-php` step right after Node 24. It takes the PHP version from `.php-version` when the root has one, else from `composer.lock` or `composer.json`, else latest. When the root has `composer.lock`, an install step in `pr/` follows: `composer install --no-interaction --no-progress --no-scripts --no-plugins`. The step gets no token, and the publishing job stays byte for byte the same.

## Changes

- The `composer` row of `TOOLCHAINS` in `packages/core/src/gate-workflow.ts`: `shivammathur/setup-php@eb7c497… # 2.40.0` with `coverage: none`, `github-token: ''` and the step's `env: COMPOSER_PROJECT_DIR: pr`. `php-version-file: pr/.php-version` is added only when the root has `.php-version`.
- Install step `Install pr/ (composer)` in `pr/`, only when the root has `composer.lock`. It comes after the Cargo fetch when a root has both.
- A toolchain row can now give its setup step an `env:` block. Only the Composer row has one.
- New fixture `fixtures/gate-workflow/composer` (`composer.json`, `composer.lock`, `.php-version`). The `gate-workflow` driver and feature map drive it and a copy without `composer.lock` and `.php-version`.
- `docs/architecture/gate-workflow.md` names the row, the pin (its tag has no `v`) and why the token input is empty. It adds `.php-version`, `composer.json` and `composer.lock` to what a repository must protect. The defaults of `aletha init` already hold them.

## After merge

none

## Risks and deviations

- Two parts of the ticket's Goal and the claims of P1 and P2 changed, in the open, after the setup-php source at the pin was read (`src/utils.ts`, `src/install.ts`, `src/scripts/tools/add_tools.sh`). The proof commands did not change.
  - `php-version-file: pr/.php-version` is rendered only when the root has `.php-version`. The action fails the job when a named version file is missing (`Could not find 'pr/.php-version' file.`). Only its default name `.php-version` falls back to `composer.lock`, `composer.json` and latest.
  - `github-token: ''` is added. The input's default is the job's token. The action writes it as `github-oauth` into `~/.composer/auth.json`, where every later step of `judge` could read it, the gate's checks among them. With the empty input no auth file is written. An explicit empty input replaces an action's default: the runner applies a default only to an input the step does not name (`src/Runner.Worker/ActionRunner.cs`, `if (!inputs.ContainsKey(key))`).
- Without a token, Composer downloads GitHub-hosted packages at GitHub's anonymous rate limit. A repository with many such packages may hit it. What Composer does then was not tried.
- Without `composer.lock` there is no install step. `composer install` would resolve and write `pr/composer.lock`, and the gate would judge a tree the pull request does not hold. This is the same rule as the Cargo row.
- The install writes `pr/vendor/`. A repository that does not ignore `vendor/` (Composer's convention) gets it counted as changed by the evidence check. The doc says so.
- A `.php-version` must hold one version as setup-php's `validatePHPVersionInput` (`src/utils.ts`) accepts it: `latest`, `lowest`, `highest`, `nightly`, `master`, `pre`, `pre-installed`, `<major>.x`, or `8`, `8.3`, `8.3.12`. It may stand after `php ` and before a `# comment`; the first line that matches counts. Anything else fails the job.
- setup-php installs Composer without a `tools` input and sets `COMPOSER_NO_INTERACTION=1`, `COMPOSER_NO_AUDIT=1` and `COMPOSER_PROCESS_TIMEOUT=0` for the later steps of `judge`. It has no cache input and saves no cache.
- The core test's "no toolchain row yet" case used `composer`. It now uses `uv` and `pip`.

## Untested until merge

- Nothing ran on GitHub Actions. The file is checked as data. What `shivammathur/setup-php` does with these inputs comes from its source at the pinned commit. That an empty `with:` input replaces its default comes from the runner's source (`src/Runner.Worker/ActionRunner.cs`), not from a run.
