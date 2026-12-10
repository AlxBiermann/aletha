## Summary

The ticket asked that `aletha init` give a PHP repository that writes its layers as a deptrac config a gate row for them. A Composer root with a `deptrac.yaml` now gets a `deptrac` row right after `phpunit`: `vendor/bin/deptrac analyse --config-file=deptrac.yaml --no-cache --no-progress`, phase `exec`. Its `fix` names the install, `composer require --dev deptrac/deptrac` (pinned in `composer.lock`), and says that a dependency across a layer is fixed at the class that depends, or the protected `deptrac.yaml` changes. A root without `deptrac.yaml` gets no row.

## Changes

- `init` writes a `deptrac` row on a Composer root with `deptrac.yaml` (`packages/core/src/config-rows.ts`).
- `--config-file=deptrac.yaml` makes the row use the file that added it. Without it deptrac reads a `deptrac.php` first, a PHP file the policy does not protect, which would replace the layers and run its own code.
- `--no-cache`: a committed `.deptrac.cache` could hide a new dependency across a layer; the row never reads it.
- `docs/architecture/init-gate.md` has the table row, what the row relies on and its limits. Everything was checked with a real deptrac 4.7.3 on PHP 8.5 (Docker image `composer:2`), the two flags also with deptrac 2.0.5.
- The `init` feature map and its driver add a Composer root with `deptrac.yaml` and one with only `deptrac.yml` and `deptrac.php`.

## After merge

none

## Risks and deviations

- The ticket's Goal named the run `vendor/bin/deptrac analyse --no-progress`. The row adds `--config-file=deptrac.yaml` and `--no-cache` for the two reasons above. I corrected the Goal of the ticket to match; no proof criterion changed.
- `vendor/` is not protected, and a committed `vendor/` survives `composer install`: a `vendor/deptrac/deptrac/deptrac` replaced by `<?php exit(0);` stayed after `composer install --no-scripts --no-plugins` and turned the row green over a violation. The `phpunit` row has the same exposure. Listed as a limit: such a change stands in the diff, and an adopter can add `vendor/**` to `protectedPaths` in `.aletha/policy.json`.
- A file `deptrac.yaml` imports is protected only by its name (`**/deptrac*.yaml`). A baseline named `deptrac.baseline.yaml` is protected; one imported under another name (`baseline.yml`) can gain `skip_violations` without a human. Listed as a limit.
- Code the config names is not protected: a `services:` entry in `deptrac.yaml` (an event subscriber or a custom collector) loads its class from unprotected `src/`. The reviewer checked with deptrac 4.7.3: a subscriber on `ProcessEvent` that called `stopPropagation()` turned `Violations 1` into `Violations 0`, exit 0. Adding the entry waits for a human; a later change to the class does not and stands in the diff. Listed as a limit.
- Exceptions made on purpose are green: `skip_violations`, an imported baseline, `exclude_files`, a ruleset entry. All live in the protected `deptrac.yaml`. Classes no layer covers are not checked (`Uncovered`, exit 0); layers that match nothing and an empty `paths` folder report 0 violations, exit 0. `--fail-on-uncovered` is left off because it would also fail every dependency on a Composer package no layer covers.
- Only `deptrac.yaml` adds a row: `deptrac.yml`, `depfile.yaml` and `deptrac.php` are not protected by the policy's `**/deptrac*.yaml`, so a row reading them would check an unprotected file.
- Phase `exec`: `vendor/bin/deptrac` loads the project's Composer autoloader, which runs every `autoload.files` entry, so the PR workflow's static judge does not run the row; the stop hook and pre-push gate do.

## Untested until merge

none
