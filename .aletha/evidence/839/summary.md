## Summary

Asked: a PHP repository that configures Psalm should get Psalm's type errors in the ratchet, so a new type error is red while the existing ones stay in the baseline. `aletha init` on a Composer root with `psalm.xml` or `psalm.xml.dist` now adds a `psalm` step after PHPMD's in the `ratchet-exec` row. The step uses the repository's own Psalm config and writes no Psalm config of its own. A Composer root without a Psalm config gets PHPMD alone, as before.

## Changes

- A lint preset row can now have a further step that a root gets only when it has one of the step's config files (`also` in `lint-preset-rows.ts`). `lintPresetAt` returns the root's steps, and `ratchetSteps` and the baseline next step take all of them.
- The Composer row's `psalm` step runs `vendor/bin/psalm --no-progress --no-cache --ignore-baseline --report-show-info=false --output-format=count --report={reports}psalm.sarif`.
- `--ignore-baseline` counts the errors that a Psalm baseline file (`errorBaseline`, at any path) would hide. `--no-cache` reads no cache. `--report-show-info=false` keeps the issues the config marks as infos out of the log.
- Exit 2 (errors found) passes the log on to the ratchet. A config Psalm cannot read (exit 1), a missing Psalm or a PHP fatal error keeps the row red.
- New rules are admitted on a change to `composer.json`, `composer.lock`, `psalm.xml` or `psalm.xml.dist`, all protected. The baseline next step and the row's fix name ``psalm with `composer require --dev vimeo/psalm` (pinned in `composer.lock`)``.
- `fixtures/sarif/psalm/` holds the logs Psalm 7.34.0 (PHP 8.5.13, Docker image `composer:2`) wrote for a probe file, with the probe's `psalm.xml` and `psalm-baseline.xml`. A test reads them.
- Docs: "Lint presets of the build tools" in `docs/architecture/init-gate.md`, the PHP row in `docs/architecture/stack-packs.md`, and the `init` feature map and its driver.

## After merge

none

## Risks and deviations

- Scope grew, in the open: `packages/cli/src/init/setup/render.ts` and `packages/cli/src/init/setup/steps.ts`. A preset can now have two steps, and these two files take every step. The `update` feature map covers `render.ts`, so it names the new step too and was driven again.
- A `@psalm-suppress` docblock hides the type error it names, and Psalm has no option to report it anyway. Aletha's own rules already count each `@psalm-suppress` docblock as a `php/no-comments` finding (checked with the probe), so a new one is red in the static `ratchet` row. If someone adds the tag to a docblock that already counts as a comment (one with prose), it hides an error and the count stays the same. The change shows in the diff.
- Stub files and plugin classes that the config names, and the PHP file its `autoloader` attribute names, can sit at paths no policy protects. The autoloader file runs on every analysis. Changing one of these changes what Psalm reports, and the change shows in the diff. `vendor/` is not protected, as for PHPMD.
- A Psalm run that analyses no file passes: `<projectFiles>` with no PHP file exits 0 with an empty log (checked with Psalm 7.34.0). So code that a change moves out of the `<projectFiles>` folders, or into an `<ignoreFiles>` path, is no longer counted. The move shows in the diff, and the config is protected.
- If the config sets `minTypeCoverage` and the coverage is too low, Psalm also exits 2. That passes, because the ratchet judges findings, not coverage.
- Phase `exec`: Psalm loads the project's Composer autoloader, which runs `autoload.files` (checked), and the config's plugins. The PR workflow's judge runs only the static phase. The stop hook and the pre-push gate run the step.

## Untested until merge

- No reference fixture runs real Psalm in CI. The logs were captured locally with Psalm 7.34.0 in Docker, and the drive does not install Psalm. No other Psalm version was checked.
