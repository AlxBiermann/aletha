import { execFile, spawnSync } from "node:child_process";
import { cpSync, existsSync, rmSync, writeFileSync } from "node:fs";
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

const APP = join(FIXTURES, "reference/php-web");
export const fixtures = [
  "composer.json",
  "composer.lock",
  ".php-version",
  "deptrac.yaml",
  "phpunit.xml",
  "psalm.xml",
  "smoke.mjs",
  "config",
  "public",
  "src",
  "templates",
  "tests",
].map((path) => `reference/php-web/${path}`);
const SESSION = `reference-php-web-${process.pid}`;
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

/** The first line `program --version` prints, or null when it does not run. */
function version(program) {
  const result = spawnSync(program, ["--version"], { cwd: APP, env, encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim().split("\n")[0] : null;
}

function doctor({ installed, install }) {
  const tools = { php: version("php"), composer: version("composer") };
  const problems = Object.keys(tools)
    .filter((tool) => tools[tool] === null)
    .map((tool) => `${tool} unavailable`);
  const bins = ["phpunit", "phpmd", "psalm", "deptrac"];
  if (!installed() || !bins.every((bin) => existsSync(join(APP, "vendor/bin", bin)))) {
    problems.push("fixture not installed");
  }
  if (problems.length) {
    throw new DriveFailure(
      `php-web doctor: ${problems.join("; ")}; install PHP 8.5 and Composer 2 and run ${install} in fixtures/reference/php-web`,
    );
  }
  console.log(`php-web doctor: ${Object.values(tools).join(", ")}`);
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
    [BIN, "init", "--repo", "acme/php-web", "--cli", 'node "$REFERENCE_CLI"'],
    0,
    ["build tools: composer (composer.json)", "created: .aletha/ratchet/phpmd.yml"],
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
  // The smoke's requests made Symfony write PHP of its own, which the preset must not count.
  for (const path of ["var/cache", "config/reference.php"]) {
    if (!existsSync(join(APP, path))) throw new DriveFailure(`Symfony did not write ${path}`);
  }
  cpSync(APP, cwd, { recursive: true });
  initScratchGit({ cwd, env: ENV, branch: "main", quiet: true });
  const command = commands(cwd);
  initialized(command, cwd);
  const gate = (rows, exit, includes) =>
    command(process.execPath, [BIN, "gate", "run", "--only", rows], exit, includes);
  gate("phpunit,ratchet,ratchet-exec,deptrac", 0, [
    "✔ phpunit",
    "✔ ratchet\n",
    "✔ ratchet-exec",
    "✔ deptrac",
    "gate: GREEN",
  ]);

  const probe = "src/Domain/Probe.php";
  const write = (body) =>
    writeFileSync(
      join(cwd, probe),
      `<?php\n\ndeclare(strict_types=1);\n\nnamespace App\\Domain;\n\nfinal class Probe\n{\n    ${body}\n}\n`,
    );
  write(
    "public static function total(int $a, int $b, int $c, int $d, int $e): int\n    {\n        return $a + $b + $c + $d + $e;\n    }",
  );
  gate("ratchet-exec", 1, [
    `${probe}: PHPMD/CodeSizeRules/ExcessiveParameterList 1 > 0 allowed`,
    "gate: RED (ratchet-exec)",
  ]);
  write("public static function answer(): int\n    {\n        return 'wrong';\n    }");
  gate("ratchet-exec", 1, [
    `${probe}: Psalm/InvalidReturnStatement 1 > 0 allowed`,
    "gate: RED (ratchet-exec)",
  ]);
  for (const [target, layer] of [
    ["App\\Controller\\PageController", "Controller"],
    ["Symfony\\Component\\HttpFoundation\\Response", "Framework"],
  ]) {
    write(`public const string TARGET = \\${target}::class;`);
    gate("deptrac", 1, [
      `App\\Domain\\Probe must not depend on ${target}`,
      `(${layer})`,
      "gate: RED (deptrac)",
    ]);
  }
}

export default async function drive() {
  const fixture = await import("../../../../fixtures/reference/php-web/smoke.mjs");
  doctor(fixture);
  try {
    await fixture.smoke(browser);
    console.log("php stopped");
  } catch (error) {
    if (error instanceof DriveFailure) throw error;
    throw new DriveFailure(`php-web smoke: ${error.message}`);
  } finally {
    rmSync(join(ROOT, ".aletha/.cache/drive", SESSION), { recursive: true, force: true });
  }
  preset();
}
