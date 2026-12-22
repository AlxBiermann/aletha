## Summary

Merge this PR: Java repositories get the full lint gate on Gradle as well as Maven, and Spring Boot
apps get a reference fixture, CI jobs and guidance for the verify skill (#830, #831, #845, #850,
#1148, #851). `aletha init` now writes a Checkstyle and a SpotBugs step for both build tools without
touching a build script. A new Spring Boot fixture proves the steps end to end, and pull requests
build, start and audit it on a clean runner. `aletha verify install` brings one more reference file,
`references/spring.md`, written from what two cold runs of the generator measured. The gate has no
JDK, so the runs with real tools are in
[this comment](https://github.com/AlxBiermann/aletha/issues/1198#issuecomment-7932961734).

## Changes

- #830: a Gradle root (8.1 or later) gets Checkstyle through an init script in `.aletha/ratchet/`;
  a root with Maven and Gradle runs it once, through Maven.
- #831: Maven and Gradle roots get SpotBugs over the main classes. The step refuses a run it can tell
  is incomplete: a task switched off, narrowed or redirected, a missing report, and a module whose
  Java sources were not compiled. The docs list the limits.
- #830, #831: a lint preset row can hold several configs and steps; every reader of the table uses
  that shape.
- #845: `fixtures/reference/spring/`: Spring Boot 4.2.1, JDK 21, an ArchUnit boundary, a Maven
  wrapper with a checksum, and a driver with its feature map.
- #850: `fixtures/verify-generated/spring/`: the skill a cold run of the generator wrote for that app,
  four features with a recorded pass, committed byte for byte.
- #1148: the verifier package `@aletha/verify-spring` and the verifier id `spring`; every install gets
  its reference, and what `init detect` prints is unchanged.
- #851: `fixtures.yml` finds Maven fixtures, builds and smokes them on the JDK `.java-version` names,
  and audits their dependencies with a pinned OSV-Scanner.

## After merge

none

## Risks and deviations

- #830, #831: the Gradle steps register their own tasks of the plugins' types instead of applying the
  plugins as the issues sketch. An applied plugin collides with a build that applies it too and takes
  over its settings.
- #830: Checkstyle is 12.3.1 on Gradle and 9.3 on Maven, the versions that fit JDK 17 and the Maven
  plugin. Their rule names differ, so a repository that moves from one build tool to the other needs
  a new baseline.
- #831: SpotBugs honours `@SuppressFBWarnings`, and no option turns that off; the docs name it as a
  limit. A root without any Java class stays red until the step is removed.
- #831: a Maven module whose Java files only another plugin compiles, such as AspectJ's, is refused.
- #830, #831: Android source sets and included builds are not judged.
- #851: OSV-Scanner reads the POM as Maven resolves it, test dependencies included (77 packages), but
  not Maven's own plugins. A new advisory turns the audit job red without a change here.
- #1148: `spring` is the one verifier id that is no detected stack. The interview finds it in the build
  file. The reference covers a web UI, not an API with a database, and only the Maven build was
  measured.
- Every repository with a preset for Maven sees SpotBugs proposed by `aletha update` and needs its
  baseline extended with that change.
- Files outside the ticket's first Scope, added to it: the files split off for the size limits, two
  tests that list presets or packages, and `.aletha/baseline.json`, where one size went down.

## Untested until merge

- The new `fixtures (spring)` and `audit (spring)` jobs run on this pull request for the first time;
  the orchestrator checks them before the merge. Their scripts ran locally on macOS, not on Linux.
