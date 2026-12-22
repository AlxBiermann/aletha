/** The generator's `references/spring.md` (#1148): what #850's runs taught about a Spring Boot web UI. */
export const reference = `# Spring

What differs for a web UI served by Spring Boot; everything else is in \`web.md\`. Measured on one
app: Spring Boot 4.2.1 on JDK 21, built by Maven 3.9.16 through its wrapper into one jar, with
embedded Tomcat, a page of static resources and one JSON route. It covers a page and the routes
beside it, driven with \`aletha drive web\`. An API whose result is a change in a database needs a
check of that state, which nothing here gives: the last section says what else was not measured.
Check each point against the repository: run its build once and the start through the runner
(\`SKILL.md\`, step 3), and read their output.

Spring is a framework, Maven and Gradle are build tools of any Java repository: this file is for a
root whose \`pom.xml\` or \`build.gradle\` names \`org.springframework.boot\`.

## The JDK

- Find the version the repository asks for: \`java.version\` in the POM's properties, a toolchain in
  the Gradle build, \`.java-version\`. A newer JDK runs the jar too, an older one refuses it. Write it
  into \`Launch\` as a minimum.
- \`doctor\` runs \`java -version\` and reads the exit code, then the major version from standard error
  (\`version "21.0.13"\`, the pattern \`/version "(\\d+)/\`). Do not look for the file: macOS has a
  \`/usr/bin/java\` without any JDK behind it, which exits 1.
- A run has no \`JAVA_HOME\`: its environment holds the path, the home directory, locale and \`CI\`.
  \`java\` has to be on the \`PATH\`, for \`doctor\` and for \`launch\`, and the fix \`doctor\` names says so.

## Build the jar with the wrapper

- Use \`./mvnw\` or \`./gradlew\` when the repository has it: it pins the build tool, and \`mvn\` or
  \`gradle\` may not be installed. Prefer the built jar over \`spring-boot:run\` or \`bootRun\`: it is what
  is deployed, it starts as one process, and nothing compiles in the middle of a drive.
- The measured build was \`./mvnw -B clean package -DskipTests\`. \`clean\` belongs to it: without it a
  resource that was removed from \`src/\` stayed in \`target/\` and was packed into the jar again,
  which no comparison of modification times shows.
- The jar is \`target/<finalName>.jar\`. The file beside it that ends in \`.jar.original\` is the jar
  without the libraries and does not start.
- The first build downloads the build tool and every library, minutes on an empty cache. That is
  why \`launch\` never builds: \`doctor\` checks that the jar is there and current and names the build
  command as the fix.

## Start it on a free port

- Start \`java -jar <jar>\` with \`--server.port=0 --server.address=127.0.0.1\`. Port 0 lets the system
  pick, so two drives run side by side. Without an address the server listens on every interface.
  These options win over \`application.properties\` and need no change in the repository.
- Two lines matter, in this order: \`Tomcat started on port 60156 (http) with context path '/'\` names
  the port, and \`Started <Class> in 0.521 seconds\` says the app is usable. \`ready\` is the second one,
  with the name of the class that has \`@SpringBootApplication\`; the port is read from \`output\`, which
  holds the lines before it.
- \`java -jar\` is one process, so the \`stop\` of \`ctx.start\` ends the server, and Spring Boot shuts
  down in order.
- Tomcat makes two work folders in the system's temp directory. A normal stop removes them, a killed
  server leaves them: give the JVM a folder of the run with \`-Djava.io.tmpdir\`.

The \`doctor\` and \`launch\` of the measured skill:

\`\`\`js
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const JAR = "target/reference-app.jar";
const BUILD = "./mvnw -B clean package -DskipTests";
const INPUTS = ["src", "pom.xml", ".mvn", "mvnw"];

/** The first of \`path\` and everything below it that was modified after \`time\`, or null. */
function newer(root, path, time) {
  const stat = statSync(join(root, path));
  if (stat.mtimeMs > time) return path;
  if (!stat.isDirectory()) return null;
  for (const name of readdirSync(join(root, path))) {
    const found = newer(root, \`\${path}/\${name}\`, time);
    if (found !== null) return found;
  }
  return null;
}

export function doctor(ctx) {
  const java = spawnSync("java", ["-version"], { encoding: "utf8" });
  const version = java.status === 0 ? /version "(\\d+)/.exec(java.stderr)?.[1] : undefined;
  if (version === undefined || Number(version) < 21) {
    ctx.fail(\`no Java 21 or newer on the PATH (found: \${version ?? "none"}); install a JDK 21\`);
  }
  if (!existsSync(join(ctx.root, JAR))) ctx.fail(\`\${JAR} is missing; run \${BUILD}\`);
  const built = statSync(join(ctx.root, JAR)).mtimeMs;
  for (const input of INPUTS) {
    if (!existsSync(join(ctx.root, input))) ctx.fail(\`\${input} is missing; restore it from git\`);
    const changed = newer(ctx.root, input, built);
    if (changed !== null) ctx.fail(\`the build is older than \${changed}; run \${BUILD}\`);
  }
}

export async function launch(ctx) {
  const temp = await ctx.tempDir();
  const options = ["--server.port=0", "--server.address=127.0.0.1"];
  const server = await ctx.start("java", [\`-Djava.io.tmpdir=\${temp}\`, "-jar", JAR, ...options], {
    ready: / Started ReferenceApplication in /,
  });
  const port = / Tomcat started on port (\\d+) \\(http\\)/.exec(server.output)?.[1];
  if (port === undefined) ctx.fail("the app logged no Tomcat port before its ready line");
  return { url: \`http://127.0.0.1:\${port}\`, stop: server.stop };
}
\`\`\`

## What \`doctor\` reads

\`doctor\` only reads: it builds nothing and starts nothing, and each failure names what is missing or
stale and the command that fixes it.

- **The JDK**, as above.
- **The jar is there.** It holds the libraries, so there is no separate install to check.
- **The jar is current.** It is one file: compare its modification time with every file and folder
  below \`src/\`, and with the build's own files: \`pom.xml\`, \`.mvn/\` and \`mvnw\`, for Gradle the build
  and settings scripts, \`gradle.properties\` and \`gradle/\`.

## A route is a feature

Tests under \`src/test/\` name the routes and what each answers. A route a user or another program
relies on, such as \`GET /api/health\`, is a feature of its own: assert its status, its content type
and its whole body. An answer that says the server is up proves nothing about what is stored behind
it: never write a feature about stored data on it.

A rule can exist twice, in Java and in the page's script. The one a drive proves is the one the user
meets; \`covers\` names that file.

## Cleanup

- The runner stops the server \`launch\` returned however a drive ends, and removes the temp folder.
  A drive leaves nothing in the checkout but its evidence, and no build tool runs, so no Gradle
  daemon stays behind.
- The build stays: the next drive and \`doctor\` use it.

## Measured on one app, no default

- The app had no database, sign-in, profile or environment variable. An app with a database needs a
  fresh one per launch and a check of its state; how to give it one was not measured.
- \`Tomcat started on port\` is embedded Tomcat's line. Jetty, Undertow and WebFlux's Netty word
  theirs differently: read yours in the start block of the first drive. A context path in that
  line (\`server.servlet.context-path\`) belongs to the URL.
- \`spring.main.log-startup-info=false\`, a log level above \`INFO\` or JSON logs take the two lines away
  or change them. \`launch\` can pass a logging option as it passes the port; that was not measured.
- Only Maven's build was run. That \`./gradlew bootJar\` writes \`build/libs/<name>-<version>.jar\` is
  Gradle's default and was not measured.
- Spring Boot's development tools restart a running app when classes change. They are not in the
  built jar, and no drive ran with them.
- A start took one to two seconds and a drive of the page under a minute, the browser's start
  included.
`;
