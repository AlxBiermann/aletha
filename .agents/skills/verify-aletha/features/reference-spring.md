---
covers:
  - "fixtures/reference/spring/**"
last_verified: 2026-12-22
status: verified
---

# reference-spring

## Sub-features

- Spring Boot serves the same `Aletha reference app` as the JavaScript fixtures, with a counter,
  todos, the empty-input alert and a `Dark mode` setting in `localStorage`. The page, script and
  styles are static resources inside the jar; any other path answers `404`.
- `GET /api/health` answers `200`, `application/json`, `{"ok":true}` from a `@RestController`.
- One Maven module, built through a wrapper that downloads a Maven pinned by checksum and commits no
  jar. The package `web` holds the route, `domain` the health rule and a tested mirror of the page's
  todo rule (`app.js` enforces it; the server keeps no todos). The ArchUnit test `BoundaryTest` keeps
  `domain` from `web` and from Spring, so `maven-verify`, the row `aletha init` gives a Maven root,
  holds the boundary. No JavaScript manifest or Aletha files.

## How to get to it (user POV)

In `fixtures/reference/spring`, with a JDK 21, run `./mvnw -B package -DskipTests`, then
`java -jar target/reference-app.jar --server.port=0 --server.address=127.0.0.1`. Spring Boot logs
`Tomcat started on port <port> (http)` and then `Started ReferenceApplication in <seconds>`
(port 8080 on every address without the options). Open that address, click `Count: 0`, submit
`New todo` with Enter or `Add`, check `Dark mode` and reload. Only the theme persists.
`curl <address>/api/health` reads the route. Stop with Ctrl+C. `node smoke.mjs` starts the built jar
itself, checks both responses without a browser and ends with `smoke ok: spring`.

## Driving it with the CLI harness

After the build in the fixture and
`pnpm exec playwright install --only-shell --no-remove chromium`, run
`node .agents/skills/verify-aletha/scripts/drive.mjs reference-spring` from the repo root. The
driver's doctor runs `java -version` and looks for the jar before starting anything, and names a
JDK 21 and `./mvnw -B package -DskipTests`. The smoke reads the port from the server's log. After
the HTTP checks, `aletha drive web` opens the page in its own session. The driver checks the heading,
controls and `reference app ready` console message without errors or warnings; one click raises
`Count: 0` to `Count: 1`; an empty Add shows `Enter a todo first` without adding an item; Enter adds
`Buy milk` and clears the alert; Add appends `Walk dog`. The page turns from white to charcoal, and
the checked box and background survive `reload`, unlike the counter and todos. A second session
opens `/api/health` and reads `{"ok":true}` as the browser shows it. The driver closes each session,
checks the browser list and waits until the server ended.

In a fresh git copy without the build, the driver runs this checkout's `init`, runs the printed
baseline command (0 violations) and commits it as the base ref. The generated `maven-verify`,
`ratchet` and `ratchet-exec` rows pass, the last one with Checkstyle and SpotBugs run by the
wrapper. Then one class `Probe` in `domain` at a time: a method with five parameters turns
`ratchet-exec` red with `Checkstyle/maxParam`, an ignored return value turns it red with
`SpotBugs/RV_RETURN_VALUE_IGNORED`, and a reference to `HealthController` turns `maven-verify` red.
The gate prints the start of a long log, so `BoundaryTest` then runs alone and names the rule.

## Gotchas

- Build in a scratch copy of this repository: the root `format` and `lint` would read a `target/`
  inside this checkout. `node .agents/skills/verify-aletha/scripts/with-copy.mjs --git -- '<build and drive>'`
  does both.
- The wrapper unpacks Maven into `MAVEN_USER_HOME` (default `~/.m2`), and Maven keeps its
  repository there too. The first build and the first gate run download; the smoke never builds.
- macOS has a `/usr/bin/java` without a JDK. It exits non-zero, so the doctor runs `java` instead of
  looking for the file.
- The preset counts every comment (`java/no-comments`): one in the sources makes the baseline
  non-zero.
- `drive.mjs doctor` checks the driver contract without needing Java. Clean proof replay checks
  `init` and the refusal without a JDK, not the browser, Maven or the two linters.
