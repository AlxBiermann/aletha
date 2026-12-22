// The app entry of the verify-reference-app skill: `aletha verify doctor|drive` imports it and calls its
// exports with the runner's ctx. Node builtins only, nothing from Aletha.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const JAR = "target/reference-app.jar";
const BUILD = "./mvnw -B clean package -DskipTests";
const JAVA = 21;
/** What the build command reads. */
const INPUTS = ["src", "pom.xml", ".mvn", "mvnw"];

/** The first of `path` and everything below it that was modified after `time`, or null. */
function newer(root, path, time) {
  const stat = statSync(join(root, path));
  if (stat.mtimeMs > time) return path;
  if (!stat.isDirectory()) return null;
  for (const name of readdirSync(join(root, path))) {
    const found = newer(root, `${path}/${name}`, time);
    if (found !== null) return found;
  }
  return null;
}

/** Read-only: checks that what the app needs is there and names the fix for anything missing. */
export function doctor(ctx) {
  const java = spawnSync("java", ["-version"], { encoding: "utf8" });
  const version = java.status === 0 ? /version "(\d+)/.exec(java.stderr)?.[1] : undefined;
  if (version === undefined || Number(version) < JAVA) {
    ctx.fail(
      `no Java ${JAVA} or newer on the PATH (found: ${version ?? "none"}); install a JDK ${JAVA} and put its bin folder on the PATH`,
    );
  }
  if (!existsSync(join(ctx.root, JAR))) ctx.fail(`${JAR} is missing; run ${BUILD}`);
  const built = statSync(join(ctx.root, JAR)).mtimeMs;
  for (const input of INPUTS) {
    if (!existsSync(join(ctx.root, input))) {
      ctx.fail(`${input} is missing; restore it with git restore ${input}`);
    }
    const changed = newer(ctx.root, input, built);
    if (changed !== null) ctx.fail(`${JAR} is older than ${changed}; run ${BUILD}`);
  }
}

/** Starts the built jar on a free port of 127.0.0.1 and resolves to its URL and its `stop()`. */
export async function launch(ctx) {
  const temp = await ctx.tempDir();
  const options = ["--server.port=0", "--server.address=127.0.0.1"];
  const server = await ctx.start("java", [`-Djava.io.tmpdir=${temp}`, "-jar", JAR, ...options], {
    ready: / Started ReferenceApplication in /,
  });
  const port = / Tomcat started on port (\d+) \(http\)/.exec(server.output)?.[1];
  if (port === undefined) ctx.fail("the app logged no Tomcat port before its ready line");
  return { url: `http://127.0.0.1:${port}`, stop: server.stop };
}

/** One `aletha drive web` call in the run's browser session; resolves to `{ code, out }`. */
export function web(ctx, label, args, expect = {}) {
  return ctx.aletha(["drive", "web", ...args, "--session", ctx.session], { label, ...expect });
}

const LINE = /^( *)- ('?)([a-z-]+)(?: "(?:[^"\\]|\\.)*")?(?: \[[^\]]*\])*\2(?::(?: (.*))?)?$/;

/** The text of each `role` element in the snapshot `out`, in order; `""` where it has none. */
export function texts(ctx, out, role) {
  const rows = [];
  for (const line of out.trimEnd().split("\n")) {
    if (/^ *- \/[a-z-]+: /.test(line)) continue; // a property, such as a link's `/url`
    const element = LINE.exec(line);
    if (!element) return ctx.fail(`cannot read the snapshot line: ${line}`);
    const [, { length: depth }, , name, text = ""] = element;
    for (const row of rows) {
      row.open &&= depth > row.depth;
      if (row.open && text) row.texts.push(text);
    }
    if (name === role) rows.push({ depth, open: true, texts: text ? [text] : [] });
  }
  return rows.map((row) => row.texts.join(" "));
}
