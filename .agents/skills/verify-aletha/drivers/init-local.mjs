// Driver of features/init-local.md: `aletha init --local`. Contract: ../SKILL.md.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
  BIN,
  DriveFailure,
  ENV,
  FIXTURES,
  OWNER_MARKER,
  ROOT,
  git,
  initRepo,
  makeTempDir,
} from "../scripts/drive.mjs";

const REFERENCES = ["vite-react", "next", "electron"];

export const fixtures = REFERENCES.map((name) => `reference/${name}/package.json`);

/** What an install or a build leaves in a reference fixture; `init --local` needs none of it. */
const UNTRACKED = ["node_modules", "dist", ".next"];
const CREATED = [
  ".agents/skills/correct",
  ".agents/skills/create-verification-skill",
  ".agents/skills/groom-task",
  ".agents/skills/work-task",
  ".agents/skills/review-task",
  ".aletha/policy.json",
  ".aletha/gate.json",
  "eslint.config.ratchet.mjs",
  ".aletha/corrections.jsonl",
];
/** The start of the `feature-map` row's fix in the gate config `init --local` writes. */
const FEATURE_MAP_FIX =
  "fix: a repository without a verify-<app> skill has no feature map yet: run the `create-verification-skill` skill in your harness";
/** How the temp repositories run this checkout's CLI; the transcript shows it as `<BIN>`. */
const CLI = `node ${/^[\w./-]+$/.test(BIN) ? BIN : `'${BIN.replaceAll("'", "'\\''")}'`}`;
/** The variables that move a harness's user-level folder: dropped, so only the temp home counts. */
const MOVED = ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "PI_CODING_AGENT_DIR", "CURSOR_PROJECT_DIR"];
const USER_ENV = Object.fromEntries(Object.entries(ENV).filter(([key]) => !MOVED.includes(key)));
const masked = (text, home, user) =>
  text.replaceAll(BIN, "<BIN>").replaceAll(home, "<ALETHA_HOME>").replaceAll(user, "<HOME>");

/**
 * Runs `aletha <args>` in `cwd` with `ALETHA_HOME=home` and `HOME=user`, a temp home folder, so the
 * user-level files `init --local` wires are never the real ones; prints the transcript, asserts it.
 */
function expect({ label, args, cwd, home, user, exit, includes }) {
  const result = spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...USER_ENV, ALETHA_HOME: home, HOME: user },
  });
  if (result.error) throw result.error;
  const code = result.status ?? 1;
  const out = result.stdout + result.stderr;
  const shown = args.map((arg) => (arg.includes(" ") ? `"${arg}"` : arg)).join(" ");
  console.log(masked(`## ${label}\n$ aletha ${shown}   (cwd: temp repository)`, home, user));
  process.stdout.write(masked(out, home, user));
  console.log(`exit ${code}`);
  const missing = includes.filter((text) => !out.includes(text));
  if (code !== exit || missing.length > 0) {
    throw new DriveFailure(
      `${label}: expected exit ${exit} and ${JSON.stringify(includes)}, got exit ${code}; missing ${JSON.stringify(missing)}`,
    );
  }
  console.log("ok\n");
  return result.stdout;
}

/** Fails the drive unless the repository's `git status --porcelain` is empty and its config as it was. */
function expectUntouched(name, tree, config) {
  const status = spawnSync("git", ["status", "--porcelain"], {
    cwd: tree,
    encoding: "utf8",
    env: ENV,
  });
  if (status.status !== 0 || status.stdout !== "") {
    throw new DriveFailure(`${name}: git status --porcelain is not empty: ${status.stdout}`);
  }
  if (readFileSync(join(tree, ".git/config"), "utf8") !== config) {
    throw new DriveFailure(`${name}: .git/config changed`);
  }
  console.log(`${name}: git status --porcelain empty, .git/config unchanged\n`);
}

/** A temp git repository of a reference fixture without its install: one commit on `main`, no remote. */
function referenceRepo(name) {
  const tree = join(makeTempDir(), "app");
  cpSync(join(FIXTURES, "reference", name), tree, {
    recursive: true,
    filter: (source) => !UNTRACKED.includes(basename(source)),
  });
  initRepo(tree, [OWNER_MARKER]);
  git(["add", "-A"], tree);
  git(["commit", "-q", "-m", "base"], tree);
  return tree;
}

/** Show that lint saw the task skills in this repository's local folder, not elsewhere. */
function expectTaskSkills(name, folder, run) {
  for (const skill of ["correct", "groom-task", "work-task", "review-task"]) {
    const file = join(folder, ".agents/skills", skill, "SKILL.md");
    if (!readFileSync(file, "utf8").includes(`name: ${skill}\n`)) {
      throw new DriveFailure(`${name}: ${file} does not name ${skill}`);
    }
  }
  expect({
    label: `${name}: skills lint checks the generator, correct, groom-task, work-task and review-task`,
    args: ["skills", "lint"],
    ...run,
    exit: 0,
    includes: ["skills ok: 5 skill(s)\n"],
  });
}

/** Run step 1 with the checkout's install and exercise the full row and per-file check. */
function driveRatchet(run, folder, config, output) {
  const { cwd, home, user } = run;
  const args = ["gate", "run", "--only", "ratchet"];
  expect({
    label: "ratchet: the missing install is red with a local fix",
    args,
    ...run,
    exit: 1,
    includes: ["npm install --prefix", "eslint eslint-plugin-aletha", "gate: RED (ratchet)"],
  });
  expectUntouched("missing install", cwd, config);
  const modules = join(folder, "node_modules");
  mkdirSync(join(modules, ".bin"), { recursive: true });
  symlinkSync(join(ROOT, "node_modules/eslint"), join(modules, "eslint"));
  symlinkSync("../eslint/bin/eslint.js", join(modules, ".bin/eslint"));
  symlinkSync(join(ROOT, "packages/eslint-plugin"), join(modules, "eslint-plugin-aletha"));
  const command = output.split("\n").find((line) => line.includes("ratchet update --init"));
  if (!command) throw new DriveFailure("ratchet: missing baseline command");
  const baseline = spawnSync("/bin/sh", ["-c", command], {
    cwd,
    encoding: "utf8",
    env: { ...USER_ENV, ALETHA_HOME: home, HOME: user },
  });
  const result = baseline.stdout + baseline.stderr;
  console.log(
    masked(`## ratchet: create the baseline\n$ ${command.trim()}\n${result}`, home, user),
  );
  const path = join(folder, ".aletha/baseline.json");
  if (baseline.status !== 0 || !result.includes(`wrote ${path},`)) {
    throw new DriveFailure("ratchet: the printed command did not create the local baseline");
  }
  expect({
    label: "ratchet: the work tree passes against the local baseline",
    args,
    ...run,
    exit: 0,
    includes: ["✔ ratchet", "gate: GREEN"],
  });
  expectUntouched("local baseline", cwd, config);
  const file = "src/change.jsx";
  writeFileSync(join(cwd, file), 'import { useEffect } from "react";\nuseEffect(() => {}, []);\n');
  const suppressions = "eslint-suppressions.json";
  writeFileSync(
    join(cwd, suppressions),
    JSON.stringify({ [file]: { "aletha/no-use-effect": { count: 1 } } }),
  );
  git(["add", file, suppressions], cwd);
  git(["commit", "-qm", "add an effect suppressed by the work tree"], cwd);
  for (const extra of [[], ["--edited", file]]) {
    expect({
      label: `ratchet: the ${extra.length ? "edit" : "full"} check reports the effect and fix`,
      args: [...args, ...extra],
      ...run,
      exit: 1,
      includes: [
        `${file}: aletha/no-use-effect 1 > 0 allowed`,
        `${file}:2:1`,
        "Fix: compute the value during render",
        "gate: RED (ratchet)",
      ],
    });
    expectUntouched("ratchet", cwd, config);
  }
}

function driveReference(name) {
  const tree = referenceRepo(name);
  const config = readFileSync(join(tree, ".git/config"), "utf8");
  const home = join(makeTempDir(), "home");
  const user = makeTempDir();
  // The rule: `<ALETHA_HOME>/app-<first 8 hex of sha256(real path of the common dir)>`.
  const hash = createHash("sha256")
    .update(realpathSync(join(tree, ".git")))
    .digest("hex");
  const folder = join(home, `app-${hash.slice(0, 8)}`);
  const run = { cwd: tree, home, user };
  expect({
    label: `${name}: before init --local, local path names no local folder`,
    args: ["local", "path"],
    ...run,
    exit: 1,
    includes: [
      `local: this repository has no local folder (${folder}); create it with aletha init --local\n`,
    ],
  });
  const output = expect({
    label: `${name}: init --local sets the local folder up`,
    args: ["init", "--local", "--cli", CLI],
    ...run,
    exit: 0,
    includes: [
      `ci: none\nlocal folder: ${folder}\n${CREATED.map((path) => `created: ${path}\n`).join("")}init: 9 created, 0 updated, 0 kept\nnext:\n1. `,
      `   npm install --prefix "${folder}" eslint eslint-plugin-aletha`,
      `${CLI} ratchet update --init --eslint-json`,
      `   claude: ${CLI} hook stop --harness claude --local\n`,
      `   codex: ${CLI} hook stop --harness codex --local\n`,
      `   codex: ${CLI} hook edit --harness codex --local\n`,
      `   ${CLI} gate run\n`,
    ],
  });
  expectUntouched(name, tree, config);
  const { stop, checks } = JSON.parse(readFileSync(join(folder, ".aletha/gate.json"), "utf8"));
  if (checks.at(-2)?.id !== "evidence" || checks.at(-1)?.use !== "aletha/review") {
    throw new DriveFailure(`${name}: expected review after evidence`);
  }
  const checklist = join(folder, ".agents/skills/review-task/references/checklist.md");
  if (!readFileSync(checklist, "utf8").includes("## Trust boundary")) {
    throw new DriveFailure(`${name}: missing independent review checklist`);
  }
  if (
    !stop?.next?.includes(`${CLI} task block {issue} "<question, options, your recommendation>"`) ||
    !stop.handoff?.includes("Round {rounds}") ||
    !stop.handoff.includes(
      `${CLI} task block {issue} "<what each round tried and what is still red>"`,
    )
  ) {
    throw new DriveFailure(`${name}: the stop steps do not name the local task block command`);
  }
  console.log(masked(`${stop.next}\n${stop.handoff}`, home, user));
  const policy = JSON.parse(readFileSync(join(folder, ".aletha/policy.json"), "utf8"));
  if (
    policy.base !== "refs/heads/main" ||
    policy.tracker?.adapter !== "local" ||
    "board" in policy
  ) {
    throw new DriveFailure(`${name}: the local policy is not the local tracker on refs/heads/main`);
  }
  expect({
    label: `${name}: after init --local, local path prints the local folder`,
    args: ["local", "path"],
    ...run,
    exit: 0,
    includes: [`${folder}\n`],
  });
  expectTaskSkills(name, folder, run);
  expect({
    label: `${name}: the gate's skills, corrections and review rows are green in the work tree`,
    args: ["gate", "run", "--only", "skills,corrections,review"],
    ...run,
    exit: 0,
    includes: ["✔ skills\n", "✔ corrections\n", "✔ review\n", "gate: GREEN\n"],
  });
  expect({
    label: `${name}: feature-map is red with its fix until the verify skill exists`,
    args: ["gate", "run", "--only", "feature-map"],
    ...run,
    exit: 1,
    includes: ["✖ feature-map\n", FEATURE_MAP_FIX, "gate: RED (feature-map)\n"],
  });
  expectUntouched(name, tree, config);
  if (name === "vite-react") driveRatchet(run, folder, config, output);
  const second = expect({
    label: `${name}: a second run keeps every path`,
    args: ["init", "--local", "--cli", CLI],
    ...run,
    exit: 0,
    includes: [
      `${CREATED.map((path) => `kept: ${path}\n`).join("")}init: 0 created, 0 updated, 9 kept\n`,
    ],
  });
  if (name === "vite-react" && second.includes("ratchet update --init")) {
    throw new DriveFailure("ratchet: asked to create a baseline that already exists");
  }
  expectUntouched(name, tree, config);
}

/** Each harness's user-level hooks file and pointer skill folder in the temp home `user`. */
function userPaths(user) {
  const omp = join(user, ".omp", "agent");
  return {
    claude: [join(user, ".claude/settings.json"), join(user, ".claude/skills/aletha-local")],
    cursor: [join(user, ".cursor/hooks.json"), join(user, ".cursor/skills/aletha-local")],
    codex: [join(user, ".codex/hooks.json"), join(user, ".agents/skills/aletha-local")],
    omp: [join(omp, "hooks/pre/aletha-local.ts"), join(omp, "skills/aletha-local")],
  };
}

const HARNESSES = ["claude", "cursor", "codex", "omp"];

/**
 * `init --local --harness claude,cursor,codex,omp` under a temp home: every harness's user-level
 * hooks file and pointer skill are created, a second repository keeps them, both repositories stay
 * untouched, and the pointer skill passes `skills lint`.
 */
function driveUserLevel() {
  const user = makeTempDir();
  const home = join(makeTempDir(), "home");
  const paths = userPaths(user);
  const all = HARNESSES.flatMap((harness) => paths[harness]);
  const args = ["init", "--local", "--harness", HARNESSES.join(","), "--cli", CLI];
  const [first, second] = [referenceRepo("vite-react"), referenceRepo("next")];
  const config = readFileSync(join(first, ".git/config"), "utf8");
  expect({
    label:
      "user level: init --local --harness claude,cursor,codex,omp wires each harness at user level",
    args,
    cwd: first,
    home,
    user,
    exit: 0,
    includes: [
      all.map((path) => `created: ${path}\n`).join(""),
      `hooks: claude: stop and edit hook in ${paths.claude[0]}\n`,
      `hooks: cursor: stop and edit hook in ${paths.cursor[0]}\n`,
      `hooks: codex: stop and edit hook in ${paths.codex[0]}\n`,
      `hooks: omp: stop and edit hook in ${paths.omp[0]}\n`,
      "init: 17 created, 0 updated, 0 kept\n",
      `claude: add ${JSON.stringify(home)} to sandbox.filesystem.allowWrite in ${paths.claude[0]}\n`,
      "open /hooks in Codex",
    ],
  });
  expectUntouched("user level", first, config);
  for (const harness of HARNESSES) {
    const text = readFileSync(paths[harness][0], "utf8");
    const wired = ["stop", "edit"].every((hook) =>
      text.includes(`hook ${hook} --harness ${harness} --local`),
    );
    if (!wired || text.includes("hook start")) {
      throw new DriveFailure(
        `${harness}: the user-level file lacks the --local stop or edit entry or has a start entry`,
      );
    }
  }
  console.log("each user-level file runs hook stop --local, hook edit --local and no hook start\n");
  expect({
    label: "user level: a second repository keeps the user-level files",
    args,
    cwd: second,
    home,
    user,
    exit: 0,
    includes: [
      all.map((path) => `kept: ${path}\n`).join(""),
      "init: 9 created, 0 updated, 8 kept\n",
    ],
  });
  expect({
    label: "user level: the pointer skill passes the skills lint",
    args: ["skills", "lint", ".claude/skills", "--root", user],
    cwd: user,
    home,
    user,
    exit: 0,
    includes: ["skills ok: 1 skill(s)\n"],
  });
}

export default function drive() {
  for (const name of REFERENCES) driveReference(name);
  driveUserLevel();
}
