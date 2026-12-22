import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const DIR = import.meta.dirname;
const JAR = join(DIR, "target/reference-app.jar");
export const build = "./mvnw -B package -DskipTests";
const RUN = ["-jar", JAR, "--server.port=0", "--server.address=127.0.0.1"];

/** The first line of `java -version`, or null without a JDK: macOS has a `java` that only says so. */
export function toolchain() {
  const { status, stderr } = spawnSync("java", ["-version"], { encoding: "utf8" });
  return status === 0 ? stderr.split("\n", 1)[0] : null;
}

export function built() {
  return existsSync(JAR);
}

/**
 * Spring Boot logs the port Tomcat took, then that the application started: usable is the second
 * line, and only the first one names the port.
 */
function ready(child) {
  return new Promise((resolve, reject) => {
    const log = [];
    let port;
    createInterface({ input: child.stderr }).on("line", (line) => log.push(line));
    createInterface({ input: child.stdout }).on("line", (line) => {
      log.push(line);
      port ??= / Tomcat started on port ([1-9]\d*) \(http\) /.exec(line)?.[1];
      if (port && / Started ReferenceApplication in /.test(line)) {
        resolve(`http://127.0.0.1:${port}`);
      }
    });
    child.once("error", reject);
    child.once("close", () => reject(new Error(`server stopped before ready: ${log.join("\n")}`)));
  });
}

async function check(origin, path, type, expected) {
  const response = await fetch(origin + path, {
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  const body = await response.text();
  const contentType = response.headers.get("content-type")?.split(";")[0];
  if (response.status !== 200 || contentType !== type || !expected.test(body)) {
    throw new Error(
      `GET ${path}: expected 200 ${type} matching ${expected}, got ${response.status} ${contentType}: ${body}`,
    );
  }
  console.log(`GET ${path}: ${response.status} ${contentType}${path === "/" ? "" : ` ${body}`}`);
}

/** The built jar, one process. Also used for the browser checks. It never builds. */
export async function smoke(visit) {
  if (toolchain() === null) throw new Error("java unavailable; install a JDK 21");
  if (!built()) {
    throw new Error(`fixture not built; run ${build} in fixtures/reference/spring`);
  }
  const child = spawn("java", RUN, { cwd: DIR, stdio: ["ignore", "pipe", "pipe"] });
  let ended = false;
  const closed = new Promise((resolve) => {
    child.once("close", () => {
      ended = true;
      resolve();
    });
  });
  const stop = () => {
    if (!ended) child.kill("SIGTERM");
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  const timeout = setTimeout(() => child.kill("SIGKILL"), 60000);
  try {
    const origin = await ready(child);
    clearTimeout(timeout);
    await check(origin, "/", "text/html", /<title>Aletha reference app<\/title>/);
    await check(origin, "/api/health", "application/json", /^\{"ok":true\}$/);
    if (visit) await visit(origin);
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error("server ended unexpectedly");
    }
  } finally {
    clearTimeout(timeout);
    stop();
    const force = setTimeout(() => child.kill("SIGKILL"), 5000);
    await closed;
    clearTimeout(force);
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

if (import.meta.main) {
  try {
    await smoke();
    console.log("smoke ok: spring");
  } catch (error) {
    console.error(`smoke failed: spring: ${error.message}`);
    process.exitCode = 1;
  }
}
