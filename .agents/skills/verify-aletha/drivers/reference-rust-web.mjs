import { execFile, spawnSync } from "node:child_process";
import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

const APP = join(FIXTURES, "reference/rust-web");
export const fixtures = [
  "Cargo.toml",
  "Cargo.lock",
  "rust-toolchain.toml",
  "deny.toml",
  "smoke.mjs",
  "crates/reference-domain",
  "crates/reference-web",
].map((path) => `reference/rust-web/${path}`);
const SESSION = `reference-rust-web-${process.pid}`;
const DOMAIN = "crates/reference-domain/src/lib.rs";
const run = promisify(execFile);
const env = {
  ...Object.fromEntries(
    Object.entries(ENV).filter(
      ([key]) => !/^(ALETHA_PLAYWRIGHT$|PWTEST_|PLAYWRIGHT_CLI_SESSION$|FORCE_COLOR$)/.test(key),
    ),
  ),
  CI: "1",
  NO_COLOR: "1",
  CARGO_TERM_COLOR: "never",
};

/** The first line `program --version` prints, or null when it does not run. */
function version(program, args) {
  const result = spawnSync(program, [...args, "--version"], { cwd: APP, env, encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim().split("\n")[0] : null;
}

function doctor({ built, build }) {
  const tools = {
    cargo: version("cargo", []),
    clippy: version("cargo", ["clippy"]),
    "cargo-deny": version("cargo", ["deny"]),
    "clippy-sarif": version("clippy-sarif", []),
  };
  const problems = [];
  if (tools.cargo === null) problems.push("cargo unavailable");
  if (!built()) problems.push("fixture not built");
  for (const tool of ["clippy", "cargo-deny", "clippy-sarif"]) {
    if (tools.cargo !== null && tools[tool] === null) problems.push(`${tool} unavailable`);
  }
  if (problems.length) {
    throw new DriveFailure(
      `rust-web doctor: ${problems.join("; ")}; install Rust with rustup and cargo install --locked cargo-deny@0.20.2 clippy-sarif@0.8.0, then run ${build} in fixtures/reference/rust-web`,
    );
  }
  console.log(`rust-web doctor: ${Object.values(tools).join(", ")}`);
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
  const items = [...list.matchAll(/- listitem \[ref=\w+\]: (.*)$/gm)].map((match) => match[1]);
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
function commands(cwd, target) {
  const options = {
    cwd,
    encoding: "utf8",
    env: { ...env, CARGO_TARGET_DIR: target, REFERENCE_CLI: BIN },
  };
  return (program, args, exit, includes) => {
    const label = [program, ...args].join(" ").replaceAll(BIN, "<cli>");
    console.log(`$ ${label}`);
    const result = spawnSync(program, args, options);
    if (result.error) throw result.error;
    process.stdout.write(result.stdout);
    process.stderr.write(result.stderr);
    console.log(`exit ${result.status}`);
    if (result.status !== exit) throw new DriveFailure(`${label}: expected exit ${exit}`);
    checkOutput(label, result.stdout + result.stderr, includes);
    return result.stdout;
  };
}

/** A fresh git copy of the fixture with init's files and a committed clean baseline. */
function initialized(command, cwd) {
  const output = command(
    process.execPath,
    [BIN, "init", "--repo", "acme/rust-web", "--cli", 'node "$REFERENCE_CLI"'],
    0,
    ["build tools: cargo (Cargo.toml)", "created: .aletha/ratchet/clippy.toml"],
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

/** The copy shares the fixture's target folder: the locked crates compile once. */
function preset(target) {
  const cwd = makeTempDir();
  cpSync(APP, cwd, { recursive: true, filter: (path) => path !== join(APP, "target") });
  initScratchGit({ cwd, env: ENV, branch: "main", quiet: true });
  const command = commands(cwd, target);
  initialized(command, cwd);
  const gate = (rows, exit, includes) =>
    command(process.execPath, [BIN, "gate", "run", "--only", rows], exit, includes);
  gate("cargo-test,ratchet-exec,cargo-deny", 0, [
    "✔ cargo-test",
    "✔ ratchet-exec",
    "✔ cargo-deny",
    "gate: GREEN",
  ]);

  const domain = readFileSync(join(cwd, DOMAIN), "utf8");
  const write = (source) => writeFileSync(join(cwd, DOMAIN), `${source}\n${domain}`);
  write(
    "#[must_use]\npub const fn total(a: u8, b: u8, c: u8, d: u8, e: u8) -> u8 {\n    a + b + c + d + e\n}",
  );
  gate("ratchet-exec", 1, [
    `${DOMAIN}: clippy/clippy::too_many_arguments `,
    `${DOMAIN}:2:1 this function has too many arguments (5/4)`,
    "gate: RED (ratchet-exec)",
  ]);
  const clippy = ["clippy", "--locked", "-p", "reference-domain", "--", "-D", "warnings"];
  const lint = { ...options(target), CLIPPY_CONF_DIR: ".aletha/ratchet" };
  expectCargo(cwd, clippy, lint, ["clippy::too_many_arguments", "too many arguments (5/4)"]);
  write("use axum::Router;");
  gate("cargo-test", 1, ["error[E0432]: unresolved import `axum`", "gate: RED (cargo-test)"]);
  expectCargo(cwd, ["build", "--locked", "-p", "reference-domain"], options(target), [
    "error[E0432]: unresolved import `axum`",
  ]);
}

function options(target) {
  return { ...env, CARGO_TARGET_DIR: target };
}

/** `cargo <args>` fails with each of `includes` in its diagnostics: the gate caps its output. */
function expectCargo(cwd, args, variables, includes) {
  const label = `cargo ${args.join(" ")}`;
  console.log(`$ ${label}`);
  const result = spawnSync("cargo", args, { cwd, env: variables, encoding: "utf8" });
  if (result.error) throw result.error;
  process.stderr.write(result.stderr);
  console.log(`exit ${result.status}`);
  if (result.status !== 101) throw new DriveFailure(`${label}: expected exit 101`);
  checkOutput(label, result.stderr, includes);
}

export default async function drive() {
  const fixture = await import("../../../../fixtures/reference/rust-web/smoke.mjs");
  doctor(fixture);
  try {
    await fixture.smoke(browser);
    console.log("reference-web stopped");
  } catch (error) {
    if (error instanceof DriveFailure) throw error;
    throw new DriveFailure(`rust-web smoke: ${error.message}`);
  } finally {
    rmSync(join(ROOT, ".aletha/.cache/drive", SESSION), { recursive: true, force: true });
  }
  preset(fixture.target);
}
