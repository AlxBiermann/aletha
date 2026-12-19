import { execFile, spawnSync } from "node:child_process";
import { cpSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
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

const APP = join(FIXTURES, "reference/python-web");
export const fixtures = [
  "pyproject.toml",
  "uv.lock",
  ".python-version",
  "mypy.ini",
  ".importlinter",
  "smoke.mjs",
  "reference_app",
].map((path) => `reference/python-web/${path}`);
const SESSION = `reference-python-web-${process.pid}`;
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

function doctor({ installed, environment, install }) {
  const uv = spawnSync("uv", ["--version"], { cwd: APP, env, encoding: "utf8" });
  const problems = [];
  if (uv.status !== 0) problems.push("uv unavailable");
  const tools = ["ruff", "mypy", "lint-imports", "pytest"];
  if (!installed() || !tools.every((tool) => existsSync(join(environment, "bin", tool)))) {
    problems.push("fixture not installed");
  }
  if (problems.length) {
    throw new DriveFailure(
      `python-web doctor: ${problems.join("; ")}; install uv and run ${install} in fixtures/reference/python-web`,
    );
  }
  console.log(`python-web doctor: ${uv.stdout.trim()}`);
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

async function browser(origin) {
  const web = webSteps(origin);
  const checked = 'checkbox "Dark mode" [checked]';
  const background = ["style", "html", "background-color"];
  try {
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
  } catch (error) {
    await web(["close"]).catch((cleanup) => console.error(`cleanup: ${cleanup.message}`));
    throw error;
  }
  await web(["close"], ["closed: session <session>"], ["was not open"]);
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
function commands(cwd, environment) {
  const options = {
    cwd,
    encoding: "utf8",
    env: { ...env, UV_PROJECT_ENVIRONMENT: environment, REFERENCE_CLI: BIN },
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
    checkOutput(label, result.stdout, includes);
    return result.stdout;
  };
}

function preset(environment) {
  const cwd = makeTempDir();
  const skip = new Set([
    ".venv",
    "dist",
    "__pycache__",
    ".pytest_cache",
    ".ruff_cache",
    ".mypy_cache",
    ".import_linter_cache",
  ]);
  cpSync(APP, cwd, {
    recursive: true,
    filter: (path) => path !== environment && !skip.has(basename(path)),
  });
  initScratchGit({ cwd, env: ENV, branch: "main", quiet: true });
  const command = commands(cwd, environment);
  const output = command(
    process.execPath,
    [BIN, "init", "--repo", "acme/python-web", "--cli", 'node "$REFERENCE_CLI"'],
    0,
    ["build tools: uv (uv.lock)", "created: .aletha/ratchet/ruff.toml"],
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
  const gate = (rows, exit, includes) =>
    command(process.execPath, [BIN, "gate", "run", "--only", rows], exit, includes);
  gate("pytest,ratchet,mypy,import-linter", 0, [
    "✔ pytest",
    "✔ ratchet",
    "✔ mypy",
    "✔ import-linter",
    "gate: GREEN",
  ]);

  const probe = "reference_app/domain/probe.py";
  const write = (source) => writeFileSync(join(cwd, probe), `${source}\n`);
  write("def total(a: int, b: int, c: int, d: int, e: int) -> int:\n    return a + b + c + d + e");
  gate("ratchet", 1, [`${probe}: ruff/too-many-parameters 1 > 0 allowed`, "gate: RED (ratchet)"]);
  command(
    "uv",
    [
      "run",
      "--no-sync",
      "ruff",
      "check",
      "--config",
      ".aletha/ratchet/ruff.toml",
      "--output-format=json",
      probe,
    ],
    1,
    ['"code": "PLR0913"', "5 > 4"],
  );
  write('answer: int = "wrong"');
  gate("mypy", 1, [probe, "Incompatible types in assignment", "gate: RED (mypy)"]);
  for (const target of ["reference_app.web", "fastapi"]) {
    write(`import ${target}`);
    gate("import-linter", 1, [
      "Domain is independent of the web layer BROKEN",
      "gate: RED (import-linter)",
    ]);
    // The gate caps output at 40 lines. The indirect FastAPI edge can push the direct one past it.
    command(
      "uv",
      ["run", "--no-sync", "lint-imports", "--config", ".importlinter", "--no-cache"],
      1,
      [
        `reference_app.domain is not allowed to import ${target}:`,
        `reference_app.domain.probe -> ${target}`,
      ],
    );
  }
}

export default async function drive() {
  const fixture = await import("../../../../fixtures/reference/python-web/smoke.mjs");
  doctor(fixture);
  try {
    await fixture.smoke(browser);
    console.log("uvicorn stopped");
  } catch (error) {
    if (error instanceof DriveFailure) throw error;
    throw new DriveFailure(`python-web smoke: ${error.message}`);
  } finally {
    rmSync(join(ROOT, ".aletha/.cache/drive", SESSION), { recursive: true, force: true });
  }
  preset(fixture.environment);
}
