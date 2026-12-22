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

const APP = join(FIXTURES, "reference/go-web");
export const fixtures = [
  "go.mod",
  "go.sum",
  ".golangci.yml",
  "smoke.mjs",
  "cmd/web",
  "internal/domain",
  "internal/web",
].map((path) => `reference/go-web/${path}`);
const SESSION = `reference-go-web-${process.pid}`;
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

/** Lists what the module's tool imports from the module cache alone: nothing is downloaded. */
const DOWNLOADED = ["list", "-mod=readonly", "-deps", "tool"];

function doctor({ toolchain, install }) {
  const go = toolchain();
  const problems = [];
  if (go === null) problems.push("go unavailable");
  else {
    const offline = { ...env, GOPROXY: "off" };
    const { status } = spawnSync("go", DOWNLOADED, { cwd: APP, env: offline, stdio: "ignore" });
    if (status !== 0) problems.push("modules not downloaded");
  }
  if (problems.length) {
    throw new DriveFailure(
      `go-web doctor: ${problems.join("; ")}; install Go and run ${install} in fixtures/reference/go-web`,
    );
  }
  console.log(`go-web doctor: ${go}`);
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
    [BIN, "init", "--repo", "acme/go-web", "--cli", 'node "$REFERENCE_CLI"'],
    0,
    ["build tools: go (go.mod)", "created: .aletha/ratchet/.golangci.yml"],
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

function preset() {
  const cwd = makeTempDir();
  cpSync(APP, cwd, { recursive: true });
  initScratchGit({ cwd, env: ENV, branch: "main", quiet: true });
  const command = commands(cwd);
  initialized(command, cwd);
  const gate = (rows, exit, includes) =>
    command(process.execPath, [BIN, "gate", "run", "--only", rows], exit, includes);
  gate("go-test,ratchet,depguard", 0, ["✔ go-test", "✔ ratchet", "✔ depguard", "gate: GREEN"]);

  const probe = "internal/domain/probe.go";
  const write = (source) => writeFileSync(join(cwd, probe), `package domain\n\n${source}\n`);
  write("func Total(a, b, c, d, e int) int {\n\treturn a + b + c + d + e\n}");
  gate("ratchet", 1, [
    `${probe}: golangci-lint/revive 1 > 0 allowed`,
    "argument-limit: maximum number of arguments per function exceeded; max 4 but got 5",
    "gate: RED (ratchet)",
  ]);
  gate("depguard", 0, ["✔ depguard"]);
  write('import "net/http"\n\nconst Status = http.StatusOK');
  gate("depguard", 1, [
    `${probe}:3:8: import 'net/http' is not allowed from list 'domain'`,
    "gate: RED (depguard)",
  ]);
}

export default async function drive() {
  const fixture = await import("../../../../fixtures/reference/go-web/smoke.mjs");
  doctor(fixture);
  try {
    await fixture.smoke(browser);
    console.log("reference-web stopped");
  } catch (error) {
    if (error instanceof DriveFailure) throw error;
    throw new DriveFailure(`go-web smoke: ${error.message}`);
  } finally {
    rmSync(join(ROOT, ".aletha/.cache/drive", SESSION), { recursive: true, force: true });
  }
  preset();
}
