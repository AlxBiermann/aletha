import { execFile, spawnSync } from "node:child_process";
import { cpSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { initScratchGit } from "../../../../fixtures/git/scratch.ts";
import {
  BIN,
  DriveFailure,
  ENV,
  FIXTURES,
  ROOT,
  git,
  makeTempDir,
  OWNER_MARKER,
} from "../scripts/drive.mjs";

const APP = join(FIXTURES, "reference/spring");
export const fixtures = [
  "pom.xml",
  "mvnw",
  ".mvn/wrapper",
  "smoke.mjs",
  "src/main",
  "src/test",
].map((path) => `reference/spring/${path}`);
const SESSION = `reference-spring-${process.pid}`;
const run = promisify(execFile);
const env = {
  ...Object.fromEntries(
    Object.entries(ENV).filter(
      ([key]) => !/^(ALETHA_PLAYWRIGHT$|PWTEST_|PLAYWRIGHT_CLI_SESSION$|FORCE_COLOR$)/.test(key),
    ),
  ),
  CI: "1",
  NO_COLOR: "1",
};

function doctor({ build, built, toolchain }) {
  const java = toolchain();
  const problems = [];
  if (java === null) problems.push("java unavailable");
  if (!built()) problems.push("fixture not built");
  if (problems.length) {
    throw new DriveFailure(
      `spring doctor: ${problems.join("; ")}; install a JDK 21 and run ${build} in fixtures/reference/spring`,
    );
  }
  console.log(`spring doctor: ${java}`);
}

function checkOutput(label, out, includes, excludes = []) {
  for (const text of includes) {
    if (!out.includes(text)) throw new DriveFailure(`${label}: missing ${text}`);
  }
  for (const text of excludes) {
    if (out.includes(text)) throw new DriveFailure(`${label}: unexpected ${text}`);
  }
}

function webSteps(origin) {
  const stable = (text) => text.replaceAll(origin, "<origin>").replaceAll(SESSION, "<session>");
  return async (args, includes = [], excludes = []) => {
    const argv = ["drive", "web", ...args, "--session", SESSION];
    const label = stable(`aletha ${argv.join(" ")}`);
    console.log(`$ ${label}`);
    const { stdout } = await run(process.execPath, [BIN, ...argv], { cwd: ROOT, env }).catch(
      (error) => {
        const diagnostic = error.stderr?.trim() || error.stdout?.trim() || error.message;
        throw new DriveFailure(`${label}: ${stable(diagnostic)}`);
      },
    );
    const out = stable(stdout);
    console.log(`${out}exit 0`);
    checkOutput(label, out, includes, excludes);
    return out;
  };
}

async function todos(web) {
  const add = ["click", 'role=button[name="Add"]'];
  const field = 'role=textbox[name="New todo"]';
  await web(add);
  await web(["snapshot"], ["alert [ref=", "]: Enter a todo first"], ["listitem"]);
  await web(["fill", field, "Buy milk"]);
  await web(["press", "Enter"]);
  await web(["snapshot"], ["listitem [ref=", "]: Buy milk"], ["Enter a todo first"]);
  await web(["fill", field, "Walk dog"]);
  await web(add);
  const list = await web(["snapshot"], [], ["alert"]);
  const items = [...list.matchAll(/- listitem\b(.*)$/gm)].map((match) =>
    match[1].replace(/^ \[ref=\w+\]: /, ""),
  );
  if (items.length !== 2 || items[0] !== "Buy milk" || items[1] !== "Walk dog") {
    throw new DriveFailure(`todos: expected Buy milk then Walk dog, got ${JSON.stringify(items)}`);
  }
}

async function page(web, origin) {
  const checked = 'checkbox "Dark mode" [checked]';
  const background = ["style", "html", "background-color"];
  await web(["open", `${origin}/`], ["opened: <origin>/ (session <session>)"]);
  await web(
    ["snapshot"],
    [
      'heading "Aletha reference app"',
      'button "Count: 0"',
      'textbox "New todo"',
      'button "Add"',
      'checkbox "Dark mode"',
    ],
    [checked, "alert", "listitem"],
  );
  await web(
    ["console"],
    ["Total messages: 1 (Errors: 0, Warnings: 0)", "[INFO] reference app ready"],
  );
  await web(["click", 'role=button[name="Count: 0"]']);
  await web(["snapshot"], ['button "Count: 1"']);
  await todos(web);
  await web(background, ["rgb(255, 255, 255)"]);
  await web(["click", 'role=checkbox[name="Dark mode"]']);
  await web(background, ["rgb(26, 26, 26)"]);
  await web(["reload"], ["ok: reload"]);
  await web(["snapshot"], [checked, 'button "Count: 0"'], ["listitem"]);
  await web(background, ["rgb(26, 26, 26)"]);
}

/** The route the server answers by itself, read as the browser shows it. */
async function health(web, origin) {
  await web(["open", `${origin}/api/health`], ["opened: <origin>/api/health (session <session>)"]);
  // The snapshot prints the page's one text node as a quoted YAML string.
  await web(["snapshot"], [': "{\\"ok\\":true}"'], ["heading", "Not Found"]);
}

/** Runs `steps` in a fresh session and closes it, also when a step fails. */
async function session(web, steps) {
  try {
    await steps();
  } catch (error) {
    await web(["close"]).catch((cleanup) => console.error(`cleanup: ${cleanup.message}`));
    throw error;
  }
  await web(["close"], ["closed: session <session>"], ["was not open"]);
}

async function browser(origin) {
  const web = webSteps(origin);
  await session(web, () => page(web, origin));
  await session(web, () => health(web, origin));
  const { stdout } = await run(join(ROOT, "node_modules/.bin/playwright"), ["cli", "list"], {
    cwd: ROOT,
    env,
  });
  if (!/### Browsers|\(no browsers\)/.test(stdout) || stdout.includes(`- ${SESSION}:`)) {
    throw new DriveFailure("playwright cli list did not confirm the session is gone");
  }
  console.log("playwright cli list: the session is gone");
}

/** Run init's own baseline command and gate rows unchanged, pointing at this checkout's CLI. */
function commands(cwd) {
  const options = { cwd, encoding: "utf8", env: { ...env, REFERENCE_CLI: BIN } };
  return (program, args, exit, includes) => {
    const label = [program, ...args].join(" ").replaceAll(BIN, "<cli>");
    console.log(`$ ${label}`);
    const result = spawnSync(program, args, options);
    if (result.error) throw result.error;
    process.stdout.write(result.stdout);
    process.stderr.write(result.stderr);
    console.log(`exit ${result.status}`);
    if (result.status !== exit) throw new DriveFailure(`${label}: expected exit ${exit}`);
    checkOutput(label, result.stdout, includes);
    return result.stdout;
  };
}

/** A fresh git copy of the fixture with init's files and a committed clean baseline. */
function initialized(command, cwd) {
  const output = command(
    process.execPath,
    [BIN, "init", "--repo", "acme/spring", "--cli", 'node "$REFERENCE_CLI"'],
    0,
    ["build tools: maven (pom.xml)", "created: .aletha/ratchet/checkstyle.xml"],
  );
  const baseline = output
    .split("\n")
    .find((line) => line.includes(" ratchet update --init --sarif "));
  if (!baseline) throw new DriveFailure("init did not give a baseline command");
  command("sh", ["-c", baseline.trim()], 0, ["wrote .aletha/baseline.json, 0 violation(s)"]);
  git(["add", "-A", "--", ".", `:(exclude)${OWNER_MARKER}`], cwd);
  git(["commit", "-qm", "baseline"], cwd);
  git(["update-ref", "refs/remotes/origin/main", "HEAD"], cwd);
  git(["switch", "-qc", "feature"], cwd);
}

/** The fixture as git tracks it, without a build: Maven compiles it in the copy. */
function copy() {
  const cwd = makeTempDir();
  cpSync(APP, cwd, { recursive: true, filter: (source) => source !== join(APP, "target") });
  initScratchGit({ cwd, env: ENV, branch: "main", quiet: true });
  return cwd;
}

function preset() {
  const cwd = copy();
  const command = commands(cwd);
  initialized(command, cwd);
  const gate = (rows, exit, includes) =>
    command(process.execPath, [BIN, "gate", "run", "--only", rows], exit, includes);
  gate("maven-verify,ratchet,ratchet-exec", 0, [
    "✔ maven-verify",
    "✔ ratchet",
    "✔ ratchet-exec",
    "gate: GREEN",
  ]);

  const domain = "src/main/java/com/example/reference/domain";
  const probe = `${domain}/Probe.java`;
  const write = (imports, body) =>
    writeFileSync(
      join(cwd, probe),
      `package com.example.reference.domain;\n\n${imports}class Probe {\n  ${body}\n}\n`,
    );
  write("", "static int total(int a, int b, int c, int d, int e) { return a + b + c + d + e; }");
  gate("ratchet-exec", 1, [
    `${probe}: Checkstyle/maxParam 1 > 0 allowed`,
    `  ${probe}:4:14 `,
    "gate: RED (ratchet-exec)",
  ]);
  write("", "static void ignored(String text) { text.trim(); }");
  gate("ratchet-exec", 1, [
    `${probe}: SpotBugs/RV_RETURN_VALUE_IGNORED 1 > 0 allowed`,
    "gate: RED (ratchet-exec)",
  ]);
  write(
    "import com.example.reference.web.HealthController;\n\n",
    "static final Class<?> WEB = HealthController.class;",
  );
  gate("maven-verify", 1, ["✖ maven-verify", "gate: RED (maven-verify)"]);
  // The gate prints the start of a long log: the boundary test alone names the reason.
  command("./mvnw", ["-B", "-q", "test", "-Dtest=BoundaryTest"], 1, [
    "Rule 'no classes that reside in a package '..domain..' should depend on",
    "references class object <com.example.reference.web.HealthController> in (Probe.java:6)",
  ]);
}

export default async function drive() {
  const fixture = await import("../../../../fixtures/reference/spring/smoke.mjs");
  doctor(fixture);
  try {
    await fixture.smoke(browser);
    console.log("the server stopped");
  } catch (error) {
    if (error instanceof DriveFailure) throw error;
    throw new DriveFailure(`spring smoke: ${error.message}`);
  } finally {
    rmSync(join(ROOT, ".aletha/.cache/drive", SESSION), { recursive: true, force: true });
  }
  preset();
}
