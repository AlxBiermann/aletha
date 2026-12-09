## Summary

The ticket asked for Aletha's own rules for PHP, in the layout of the Python rules: no comments,
no imperative timers, no flake workarounds. `aletha rules` now reports them in `.php` files as
`ast-grep/php/no-comments`, `ast-grep/php/no-imperative-timers` and
`ast-grep/php/no-flake-workarounds`, each message naming PHP's fix, so `aletha ratchet --sarif`
counts them like the Python ones. Each `ast-grep-ignore` in a `.php` file is counted as a
suppression too.

## Changes

- `php/no-comments` reports every comment (`//`, `#`, `/* */`, `/** */`), except a `#!` line
  before `<?php` and a docblock whose every non-empty line is a type tag PHPStan reads (`@var`,
  `@param`, `@return`, `@template…`, `@extends`, `@phpstan-type`, …). A docblock with prose,
  `@phpstan-ignore…` and `@psalm-suppress` are reported. Attributes (`#[…]`) are code.
- `php/no-imperative-timers` reports `sleep`, `usleep`, `time_nanosleep` and `time_sleep_until`,
  in any letter case, also as `\sleep(…)` and through `use function sleep as nap`.
- `php/no-flake-workarounds` reports `markTestSkipped` and `markTestIncomplete` on `$this`,
  `self`, `static` or `parent` when they are not inside an `if` (`if (true)` does not count as
  one). PHPUnit's `#[Requires…]` attributes pass.
- `fixtures/rules/php/` holds these forms. `rules.test.ts` checks the PHP fixture's SARIF log and
  messages next to the Python ones, and `ast-grep test` checks every rule test. The `rules`
  driver runs `aletha rules` and the ratchet on the PHP fixture as well.
- `docs/architecture/stack-packs.md` has the PHP rows of "Rules per language": what each rule
  reports, what it allows, and what it misses.

## After merge

none

## Risks and deviations

- One Scope line was added openly: `packages/cli/src/rules/suppressions.ts`, which gets the `.php`
  extension (measured: ast-grep 0.51.3 parses only `.php` as PHP). Without it, `run.test.ts`'s
  check that every rules folder has known extensions fails, and `ast-grep-ignore` in `.php` files
  would go uncounted.
- Beyond the ticket's list: a `#!` line before `<?php` is allowed (as it is for Python), the
  allowed docblock tags also include the `-read`/`-write`, `param-out` and `template-contravariant`
  variants, and the `@phpstan-`/`@psalm-` forms of `type`, `import-type`, `assert…`, `self-out` and
  `this-out`. `parent::markTestSkipped` is reported as well.
- Known misses (listed in the doc): a description after a type tag on the same line passes; a type
  spread over several docblock lines is reported; string callables (`call_user_func('sleep', 1)`)
  are not seen; `sleep(…)` is reported even when a namespace defines its own `sleep`;
  `TestCase::markTestSkipped`, `$this?->markTestSkipped` and skips through a helper are not seen.
- `rules.test.ts` now reads the number of rule tests from the files instead of a fixed `4`. The
  test that lists every rule id still fixes the count.

## Untested until merge

none
