## Summary

Run `aletha init` in a Maven repository to add Checkstyle to the ratchet without changing the POM. The first baseline command includes Java production and test sources, with a separate report for every module. Maven runs only in the execution phase; the static check still runs Aletha's own rules.

## Changes

- Write `.aletha/ratchet/checkstyle.xml` for complexity 10, four parameters, three levels of nesting, 60 method lines and 400 file lines.
- Use `./mvnw` when present, otherwise `mvn`. Maven downloads Build Helper 3.9.0 and the Checkstyle plugin 3.6.0; there is no separate linter installation step.
- Count Checkstyle 9.3 findings by file and rule. A second five-parameter method in the same test file fails against a baseline of one.
- Keep reports separate even when two modules have the same artifact id in different groups. A Maven failure, missing report or a module using different Checkstyle rules stops the row before it can judge partial output.

## After merge

none

## Risks and deviations

- P4 originally asked for no static row without `package.json`. Since #821 requires `aletha-rules` on every build-tool root, P4 now requires that static row without ESLint or Checkstyle and Checkstyle exclusively in `ratchet-exec`. The proof command is unchanged.
- Added `setup/steps.ts` and `gate-plan.test.ts` to scope to omit the unnecessary install and keep the real green/red own-rules test offline. It uses Gradle while Gradle has no lint preset; #830 will need to account for that. Maven still has explicit static-row coverage.
- The plugin has no command-line switch for including tests. Build Helper adds the project's test source directory for this invocation only. POM settings can override command-line properties. If the step reports an incomplete reactor, check `skip`, `outputFile`, `configLocation` and source filters in the effective POM.
- Recorded the repeated POM override problem in `.aletha/corrections.jsonl`. The row reads Maven's own project inventory instead of invoking a separate plugin that could overwrite a project's properties file.
- Nesting counts `if`, `for` and `try` separately. File length includes blank lines and comments. The static PR judge does not run Maven; run the full gate locally to catch new Checkstyle findings.
- Verified with checksum-checked Maven 3.9.16 and JDK 21, including the boundaries and the first value above each. CI replays SARIF and plugin configuration events without downloading Maven plugins. An unfamiliar Maven log format fails the row rather than accepting an incomplete reactor.

## Untested until merge

none
