// J5: one developer, no remote. Only the stop event comes from us rather than a live harness.
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { initScratchGit } from "../../../../fixtures/git/scratch.ts";
import { BIN, DriveFailure, ENV, FIXTURES, ROOT, makeTempDir } from "../scripts/drive.mjs";

const APP = "reference/vite-react";
const SKILL = "verify-generated/vite-react/verify-reference-app";
export const fixtures = [APP, SKILL];

const CLI = `node ${/^[\w./-]+$/.test(BIN) ? BIN : `'${BIN.replaceAll("'", "'\\''")}'`}`;
const P1 = "node src/todo.js '  Buy milk  '";
const P2 = "node src/todo.js '   '";
const TASK = `# Check one todo

## Goal

Provide a Node command for checking a todo before entering it in the app. Print the first argument with surrounding whitespace removed, preserving internal spaces. Reject a blank or missing argument with the same message as the form.

## Proof criteria

- [ ] **P1** \`${P1}\` exits 0 and prints exactly \`Buy milk\`.
- [ ] **P2** \`${P2}\` exits 1 and prints exactly \`Enter a todo first\`.

## Scope

- \`src/todo.js\`

## Blocked by

none

## Playbook

feature
`;
const SOURCE = `const todo = process.argv[2]?.trim();
if (todo) {
  console.log(todo);
} else {
  console.error("Enter a todo first");
  process.exitCode = 1;
}
`;

// The second agent reviewed task show 2 and the committed diff against main with review-task's
// checklist. Replay that verdict offline only for the reviewed change, never sign a new diff.
const REVIEW = {
  schema: 1,
  issue: 2,
  reviewer: "omp task TodoFixtureReview",
  changedHash: "7dcc5f0cf8ccfa8232a2ea473ac5ab2072afaf511f3974be236b90890a020727",
  verdict: "approve",
  findings: [],
};

function check(ok, message) {
  if (!ok) throw new DriveFailure(message);
}

function parse(text, label) {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new DriveFailure(`${label}: expected JSON: ${error.message}`);
  }
}

function repository() {
  const dir = realpathSync(makeTempDir());
  const cwd = join(dir, "vite-react");
  // Allowlist: neither credentials nor harness overrides nor an enclosing proof's
  // ALETHA_EVIDENCE_RUN (which would exempt the fixture from its evidence check).
  const env = {
    PATH: ENV.PATH,
    HOME: join(dir, "user"),
    ALETHA_HOME: join(dir, "state"),
    CI: "1",
    NO_COLOR: "1",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_ALLOW_PROTOCOL: "",
    GIT_AUTHOR_NAME: ENV.GIT_AUTHOR_NAME,
    GIT_AUTHOR_EMAIL: ENV.GIT_AUTHOR_EMAIL,
    GIT_COMMITTER_NAME: ENV.GIT_COMMITTER_NAME,
    GIT_COMMITTER_EMAIL: ENV.GIT_COMMITTER_EMAIL,
  };
  mkdirSync(env.HOME);
  cpSync(join(FIXTURES, APP), cwd, {
    recursive: true,
    filter: (path) => !["node_modules", "dist"].includes(basename(path)),
  });
  initScratchGit({ cwd, env, branch: "main" });
  const git = (...args) => execFileSync("git", args, { cwd, env, encoding: "utf8" }).trimEnd();
  git("add", ".");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD");
  const config = readFileSync(join(cwd, ".git/config"));
  function clean(step) {
    const status = git("status", "--porcelain", "--untracked-files=all");
    check(!status, `${step}: dirty work tree: ${status}`);
    check(git("remote") === "", `${step}: unexpected remote`);
    check(config.equals(readFileSync(join(cwd, ".git/config"))), `${step}: .git/config changed`);
  }
  clean("base commit");
  return { dir, cwd, env, git, clean, base };
}

function commands({ dir, cwd, env, clean }) {
  function run(file, args, expected, input) {
    const label = file === process.execPath ? ["aletha", ...args.slice(1)].join(" ") : args[1];
    const show = (text) => text.replaceAll(BIN, "<BIN>").replaceAll(dir, "<temp>");
    console.log(show(`$ ${label}`));
    const result = spawnSync(file, args, { cwd, env, input, encoding: "utf8" });
    if (result.error) throw new DriveFailure(`${label}: ${result.error.message}`);
    const { status, signal, stdout, stderr } = result;
    process.stdout.write(show(stdout + stderr));
    console.log(`exit ${status ?? signal}`);
    check(status === expected, `${label}: expected exit ${expected}, got ${status ?? signal}`);
    clean(label);
    return { stdout, stderr };
  }
  function cli(args, includes, exit = 0) {
    const { stdout, stderr } = run(process.execPath, [BIN, ...args], exit);
    for (const text of includes) {
      check((stdout + stderr).includes(text), `${args.join(" ")}: missing ${text}`);
    }
    return stdout;
  }
  const shell = (command, input) => run("/bin/sh", ["-c", command], 0, input);
  return { cli, shell };
}

function setup({ env, cli, shell }) {
  const init = cli(
    ["init", "--local", "--harness", "claude", "--cli", CLI],
    ["npm install --prefix", "eslint eslint-plugin-aletha", "ratchet update --init"],
  );
  const folder = cli(["local", "path"], [`${env.ALETHA_HOME}/`]).trim();
  check(folder.startsWith(`${env.ALETHA_HOME}/`), "local path: expected the fresh state root");
  // Supply the real local install offline, then run init's baseline command unmodified.
  const modules = join(folder, "node_modules");
  mkdirSync(join(modules, ".bin"), { recursive: true });
  symlinkSync(join(ROOT, "node_modules/eslint"), join(modules, "eslint"));
  symlinkSync("../eslint/bin/eslint.js", join(modules, ".bin/eslint"));
  symlinkSync(join(ROOT, "packages/eslint-plugin"), join(modules, "eslint-plugin-aletha"));
  const command = init.split("\n").find((line) => line.includes("ratchet update --init"));
  check(command, "init: no baseline command");
  const { stdout } = shell(command);
  check(stdout.includes(`wrote ${folder}/.aletha/baseline.json,`), "baseline not created locally");
  cpSync(join(FIXTURES, SKILL), join(folder, ".agents/skills", basename(SKILL)), {
    recursive: true,
  });
  cli(["verify", "list"], ["counter\tverified", "dark-mode\tverified", "todos\tverified"]);
  const settings = join(env.HOME, ".claude/settings.json");
  const handler = parse(readFileSync(settings, "utf8"), settings).hooks?.Stop?.[0]?.hooks?.[0];
  check(
    handler?.type === "command" && handler.command === `${CLI} hook stop --harness claude --local`,
    "init: expected Claude's local Stop command in user settings",
  );
  return { folder, stop: handler.command };
}

function start({ dir, cwd, folder, cli, git, clean, base }) {
  const requirement = join(dir, "requirement.md");
  const slice = join(dir, "slice.md");
  writeFileSync(requirement, "# Check todos before entry\n\nCheck todo text from the terminal.\n");
  cli(["task", "new", requirement], ["#1\n"]);
  cli(["task", "next"], ["groom: #1 Check todos before entry\n"]);
  writeFileSync(slice, TASK);
  cli(["task", "new", slice, "--status", "Ready", "--parent", "1"], ["#2\n"]);
  cli(["task", "next"], ["start: #2 Check one todo\n"]);
  const policy = join(folder, ".aletha/policy.json");
  const { branchPrefix } = parse(readFileSync(policy, "utf8"), policy);
  const branch = `${branchPrefix}2-check-one-todo`;
  cli(["task", "start", "2"], ["criteria frozen now:", `started: #2 on ${branch}\n`]);
  check(git("branch", "--show-current") === branch, "task start: wrong branch");
  check(git("rev-parse", "HEAD") === base, "task start: not at the base commit");
  writeFileSync(join(cwd, "src/todo.js"), SOURCE);
  git("add", "src/todo.js");
  git("commit", "-qm", "Check one todo");
  clean("task commit");
  check(git("diff", "--name-only", base) === "src/todo.js", "expected only src/todo.js");
  return { branch, head: git("rev-parse", "HEAD") };
}

function stopHook({ cwd, shell, stop, folder }, verdict) {
  const input = JSON.stringify({
    hook_event_name: "Stop",
    session_id: "local-mode",
    cwd,
    stop_hook_active: verdict === "blocked task",
  });
  const { stdout, stderr } = shell(stop, input);
  check(!stderr, `Stop (${verdict}): ${stderr}`);
  if (verdict === "red") {
    const { decision, reason } = parse(stdout, "Stop");
    check(
      decision === "block" &&
        reason.includes("gate: RED (evidence, review)") &&
        reason.includes("evidence.json is missing") &&
        reason.includes("review.json is missing"),
      "Stop: expected a block for missing evidence and review",
    );
  } else {
    check(!stdout, `Stop (${verdict}): expected silence`);
  }
  const rounds = readFileSync(join(folder, ".aletha/evidence/2/rounds.jsonl"), "utf8").trimEnd();
  const actual = rounds.split("\n").map((line) => parse(line, "stop round").verdict);
  const expected = verdict === "green" ? "red,green" : "red";
  check(
    actual.join() === expected,
    `Stop (${verdict}): expected rounds ${expected}, got ${actual}`,
  );
  console.log(`Stop (${verdict}): ${stdout ? "block" : "allow"}; judged rounds: ${actual}`);
}

function verify(run) {
  const { cli, branch, folder } = run;
  stopHook(run, "red");
  cli(["task", "block", "2", "Keep internal spaces?"], ["blocked: #2; the session can stop"]);
  stopHook(run, "blocked task");
  cli(["task", "set", "2", "--status", "Ready"], ["#2  Ready"]);
  cli(["task", "start", "2"], [`resumed: #2 on ${branch}`]);
  cli(
    ["evidence", "run", "P1", "Trim the todo", "--expect-output", "^Buy milk$", "--", P1],
    ["✔ P1"],
  );
  cli(["task", "done"], ["task: missing P2"], 1);
  cli(
    [
      "evidence",
      "run",
      "P2",
      "Reject blank input",
      "--expect-exit",
      "1",
      "--expect-output",
      "^Enter a todo first$",
      "--",
      P2,
    ],
    ["✔ P2"],
  );
  cli(["task", "done"], ["review.json is missing", "gate: RED (review)"], 1);
  cli(["task", "list"], ["#1  Backlog", "#2  In progress"]);
  const key = cli(["review", "hash"], []);
  check(key === `${REVIEW.changedHash}\n`, "fixture diff changed: obtain a new independent review");
  writeFileSync(join(folder, ".aletha/evidence/2/review.json"), JSON.stringify(REVIEW));
  cli(["review", "check"], [`review ok: approve by ${REVIEW.reviewer}, 0 findings, current`]);
  stopHook(run, "green");
  cli(["task", "done"], ["✔ P1", "✔ P2", `verified: #2 on ${branch}: 2 proof(s), gate green`]);
  const list = cli(["task", "list"], ["#1  Done", "#2  Done"]);
  check(
    list === "#1  Done  -  -  Check todos before entry\n#2  Done  -  -  Check one todo\n",
    "task list: expected exactly the completed requirement and slice",
  );
}

export default function drive() {
  const repo = repository();
  const run = { ...repo, ...commands(repo) };
  const local = { ...run, ...setup(run) };
  const { branch, head } = start(local);
  verify({ ...local, branch });
  const { git, base } = repo;
  const expected = [`${base} refs/heads/main`, `${head} refs/heads/${branch}`].sort();
  const refs = git("for-each-ref", "--format=%(objectname) %(refname)").split("\n").sort();
  check(refs.join("\n") === expected.join("\n"), `unexpected refs: ${refs}`);
  check(git("branch", "--show-current") === branch, "task done: no longer on the task branch");
  console.log(`Clean after every step; no remote, unchanged .git/config, only ${branch} added.`);
}
