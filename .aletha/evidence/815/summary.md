## Summary

The ticket asked for Aletha's own rules for Java, in the layout of the Python rules. `aletha rules`
now also scans `.java` files and reports comments, guessed-duration sleeps, switched-off tests and
retried tests, each with a message that names the fix, so `aletha ratchet check --sarif` holds a
Java repository to the same four rules as TypeScript and Python. An `// ast-grep-ignore` in a
`.java` file is counted like one in a `.py` file.

## Changes

- `java/no-comments` reports every `//` and `/* */` comment, Javadoc, `//noinspection` and
  `// @formatter:off` included.
- `java/no-imperative-timers` reports `Thread.sleep(…)` and `TimeUnit.<UNIT>.sleep(…)`, also
  fully qualified and through `import static`; Awaitility, `future.get(timeout, unit)` and
  `latch.await(timeout, unit)` pass.
- `java/no-flake-workarounds/skipped` reports `@Disabled` and `@Ignore`; the conditional
  annotations (`@DisabledOnOs`, `@EnabledIf…`) pass.
- `java/no-flake-workarounds/retried` reports `@RetryingTest` and `@RepeatedIfExceptionsTest`;
  `@RepeatedTest` passes (every repetition must pass).
- `ast-grep-ignore` in `.java` files is counted as `ast-grep/suppression`
  (`packages/cli/src/rules/suppressions.ts`, added to the ticket's Scope for this).
- The rules tests now run per fixture (`fixtures/rules/java/` next to the Python one), and the
  `rules` driver drives both languages.
- `docs/architecture/stack-packs.md` has the four Java rows of "Rules per language", with what each
  rule allows and what is out of its reach.

## After merge

none

## Risks and deviations

- `packages/cli/src/rules/suppressions.ts` was added to the ticket's Scope during the work, openly
  with `gh issue edit`: without Java's extension an `// ast-grep-ignore` in a `.java` file would
  hide a finding without a count.
- `@Disabled` and `@Ignore` are matched by their simple name, whichever package they come from, as
  the ticket's measured pattern does; an unrelated annotation with that name is reported too.
- Out of reach, listed in the docs: a `TimeUnit` held in a variable, `sleep(…)` in a subclass of
  `Thread`, sleeping helpers such as Guava's `sleepUninterruptibly`, own annotations
  meta-annotated with `@Disabled`, TestNG's `enabled = false`, and retries configured in
  `pom.xml` or `build.gradle`.

## Untested until merge

none
