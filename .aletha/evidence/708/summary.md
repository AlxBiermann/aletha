## Summary

The ticket asked the generated pull-request workflow to set up the JDK of a Maven or Gradle repository. With `aletha gate workflow --root <dir>`, a root with `pom.xml` or a Gradle build now gets one pinned `actions/setup-java` step (Temurin) right after Node 24. The step takes the Java version from the root's `.java-version`, else the latest release. No Maven or Gradle command runs, because each would execute code the pull request controls. The publishing job stays byte for byte the same.

## Changes

- The `maven` and `gradle` rows of `TOOLCHAINS` in `packages/core/src/gate-workflow.ts` share one row: `actions/setup-java@d1374f8… # v6.3.0` with `distribution: temurin` and `java-version-file: pr/.java-version` or `java-version: latest`. A root with both gets the step once, before a Go step when there is one.
- No install step for either tool, and no `cache` input, since `actions/setup-java` caches only when `cache` names a build tool.
- New fixture `fixtures/gate-workflow/gradle` (`build.gradle.kts`, `.java-version`). The `gate-workflow` driver and feature map now drive it.
- `docs/architecture/gate-workflow.md` names the JDK row, why there is no install, why only `.java-version` is read, the pin, and adds `.java-version` to what a repository must protect. The defaults of `aletha init` already hold it.

## After merge

none

## Risks and deviations

- The ticket's goal named `.java-version`, `.sdkmanrc` and `.tool-versions` as version files. Only `.java-version` is read. An `.sdkmanrc` or `.tool-versions` often names other tools only (an asdf `.tool-versions` with just `nodejs`), and `actions/setup-java` then fails with "No supported version was found in file …". The renderer sees file names only, so it cannot tell such a file apart, and a root with only those gets `java-version: latest`. To pin the JDK, add a `.java-version`.
- The CLI test's cache check used to require a `cache` input set to `false` on every setup step. It now expects each action's own cache inputs: `cache: false` for `actions/setup-go`, none for `actions/setup-java`. Setting `cache: false` there would make the action fail with `unknown package manager specified: false` (its `src/cache.ts` at v6.3.0).

## Untested until merge

- Nothing ran on GitHub Actions. The file is checked as data. What `actions/setup-java` does with `java-version-file`, `java-version: latest` and an unset `cache` comes from its README and source at the pinned tag.
