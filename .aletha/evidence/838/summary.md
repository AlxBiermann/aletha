## Summary

Asked: on a PHP repository (`composer.json`), `aletha init` should hold PHP code to the ratchet's thresholds as it does for Python, Go and Rust. It now writes `.aletha/ratchet/phpmd.yml`, a PHPMD 3 ruleset with the four thresholds PHPMD has, and adds a `ratchet-exec` row. That row runs PHPMD from `vendor/bin/` over the whole repository into SARIF and judges the log against the baseline. The baseline next step and the row's fix tell the user to run `composer require --dev phpmd/phpmd:^3`.

## Changes

- `aletha init` on a Composer root writes `.aletha/ratchet/phpmd.yml`: `CyclomaticComplexity` 10, `ExcessiveParameterList` 4, `ExcessiveMethodLength` 60, `ExcessiveClassLength` 400. PHPMD 3 reports a value above `maximum`, so each limit is the largest value that passes; the two length rules skip blank and comment lines.
- The new `ratchet-exec` row runs `"$root/vendor/bin/phpmd" analyze --ruleset phpmd.yml --strict --quiet --ignore-violations-on-exit …` from `.aletha/ratchet`. It skips `node_modules/` at any depth and skips `vendor/` and the build output folders only at the root.
- `--strict` reports findings hidden by a `@SuppressWarnings` docblock or a `#[SuppressWarnings]` attribute. `--ruleset` replaces any `phpmd.yml` or `phpmd.xml.dist` of the repository. Running from `.aletha/ratchet` keeps PDepend from reading an unprotected `pdepend.yml` at the root.
- Findings exit 0. A file PHPMD cannot parse exits 3, and the row prints that file's error line and stays red. A missing PHPMD or PHPMD 2 also ends the row red.
- New rules are admitted on a change to `composer.json`, `composer.lock`, `.aletha/ratchet/` or `.aletha/gate.json`. All of these are protected.
- `fixtures/sarif/phpmd/` holds real logs from PHPMD 3.0.0 on PHP 8.5.13 (Docker image `composer:2`), and a test reads them.
- Docs: the PHP row in `docs/architecture/init-gate.md` and `docs/architecture/stack-packs.md`, and the `init` feature map and its driver.

## After merge

none

## Risks and deviations

- Deviations from the ticket text, which I edited to match. The ticket named PHPMD 2's CLI and an XML ruleset at `.aletha/ratchet/phpmd.xml`. `composer require` now installs PHPMD 3.0.0, which has an `analyze` command and YAML rulesets and reports values above `maximum`. PHPMD 2 reported values equal to its threshold. So the ruleset is `.aletha/ratchet/phpmd.yml` and the install pins `^3`. The phase is `exec`, not `static`: `vendor/bin/phpmd` loads the project's Composer autoloader, which runs `autoload.files`. No proof criterion changed.
- Scope grew, in the open: `packages/cli/src/init/gate-plan.test.ts`, because its own-rules cases used Composer as the build tool without a preset; they now use Maven. `run.test.ts` made the same move. `setup/steps.ts` left the Scope because it needed no change.
- Gaps, listed in `init-gate.md`: PHPMD has no rule for nesting depth (`max-depth` 3) and none for file length. `ExcessiveClassLength` adds up a class's method lines, so properties, constants and signatures do not count. A closure's branches count toward the function that holds it.
- PDepend always skips any path segment that starts with `.git`, `.svn`, `CVS`, `.bzr`, `.hg` or `SCCS`, in any case (for example `src/CvsReader.php`), and no option turns this off. Moving code there hides its findings, but the move shows in the diff. When the repository's own path has such a folder, every file would be skipped, so the step refuses that root with exit 1.
- A file PHPMD cannot parse keeps the row red until it parses or a human excludes it in the protected ruleset. PHPMD does not count parse errors as findings.
- `vendor/` is not protected, and a committed `vendor/` survives the install. The `phpunit` and `deptrac` rows have the same exposure.
- The PR workflow's judge runs only the static phase, so it never runs `ratchet-exec`. The stop hook and the pre-push gate do.

## Untested until merge

- No reference fixture runs real PHPMD in CI. The logs were captured locally with PHPMD 3.0.0 in Docker, and the drive does not install PHPMD.
