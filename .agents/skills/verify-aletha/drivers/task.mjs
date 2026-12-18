// Driver of features/task.md: the local tracker. Contract: ../SKILL.md.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { BIN, DriveFailure, ENV, FIXTURES, git, initRepo, makeTempDir } from "../scripts/drive.mjs";

const LOCAL_POLICY = "policy/cases/valid/tracker-local-without-board.json";
const TRACKED_POLICY = "policy/valid/.aletha/policy.json";

export const fixtures = [LOCAL_POLICY, TRACKED_POLICY];

const READY = `# Export the report as CSV

## Goal

Users can export a report as CSV.

## Proof criteria

- [ ] **P1** The export writes one row per entry: \`npm test -- export\` exits 0.

## Scope

- \`src/export/**\` new

## Blocked by

none

## Playbook

feature
`;

/**
 * Runs `aletha task <args>` in `cwd` with `ALETHA_HOME=home`, prints it, and asserts the exit and
 * the output (stdout, then stderr): `out` equal, or each of `includes` in it.
 */
function expectTask({ label, cwd, home, args, exit, out: expected, includes = [] }) {
  const result = spawnSync(process.execPath, [BIN, "task", ...args], {
    cwd,
    encoding: "utf8",
    env: { ...ENV, ALETHA_HOME: home },
  });
  if (result.error) throw result.error;
  const code = result.status ?? 1;
  const out = result.stdout + result.stderr;
  console.log(`## ${label}`);
  console.log(`$ aletha task ${args.join(" ")}  (cwd: ${cwd})`);
  process.stdout.write(out);
  console.log(`exit ${code}`);
  const missing = includes.filter((text) => !out.includes(text));
  if (code !== exit || (expected !== undefined && out !== expected) || missing.length > 0) {
    const want =
      expected === undefined ? `output with ${JSON.stringify(includes)}` : JSON.stringify(expected);
    throw new DriveFailure(`${label}: expected exit ${exit} and ${want}`);
  }
  console.log("ok\n");
}

/** The repository's `git status --porcelain`; a non-empty one fails the drive. */
function expectClean(tree) {
  const result = spawnSync("git", ["status", "--porcelain", "--untracked-files=all"], {
    cwd: tree,
    encoding: "utf8",
    env: ENV,
  });
  if (result.status !== 0 || result.stdout !== "") {
    throw new DriveFailure(
      `git status --porcelain is not empty in the repository: ${result.stdout}`,
    );
  }
}

/** Asserts the files of the task folder. */
function expectFiles(tasks, expected) {
  const found = existsSync(tasks) ? readdirSync(tasks).sort() : [];
  console.log(`task folder: ${found.join(" ") || "(none)"}\n`);
  if (found.join(" ") !== expected.join(" ")) {
    throw new DriveFailure(`expected the task folder to hold ${expected.join(" ") || "nothing"}`);
  }
}

export default function drive() {
  const tree = join(makeTempDir(), "app");
  mkdirSync(join(tree, "src"), { recursive: true });
  writeFileSync(join(tree, "src/main.js"), "export {};\n");
  initRepo(tree, []);
  git(["add", "-A"], tree);
  git(["commit", "-q", "-m", "base"], tree);
  const home = join(makeTempDir(), "home");
  // The folder as `aletha local path` names it, so its rule lives in one place (features/local.md).
  const named = spawnSync(process.execPath, [BIN, "local", "path"], {
    cwd: tree,
    encoding: "utf8",
    env: { ...ENV, ALETHA_HOME: home },
  }).stderr;
  const folder = /no local folder \((.+)\);/.exec(named)?.[1];
  if (folder === undefined) throw new DriveFailure(`aletha local path named no folder: ${named}`);
  const tasks = join(folder, ".aletha/tasks");
  mkdirSync(join(folder, ".aletha"), { recursive: true });
  copyFileSync(join(FIXTURES, LOCAL_POLICY), join(folder, ".aletha/policy.json"));
  const inbox = makeTempDir();
  const cwd = join(tree, "src");
  const run = (spec) => expectTask({ cwd, home, ...spec });

  const requirement = join(inbox, "requirement.md");
  writeFileSync(requirement, "# Reports can be exported\n\nAs CSV now, PDF later.\n");
  run({
    label: "a requirement is filed as #1 (Backlog)",
    args: ["new", requirement],
    exit: 0,
    out: "#1\n",
  });

  const noProof = join(inbox, "no-proof.md");
  writeFileSync(noProof, READY.replace(/## Proof criteria\n\n.*\n\n/, ""));
  run({
    label: "a Ready task without proof criteria is refused",
    args: ["new", noProof, "--status", "Ready"],
    exit: 1,
    out: `task: ${noProof} is not ready: section "## Proof criteria" is missing\n`,
  });
  expectFiles(tasks, ["1.json", "1.md"]);

  const ready = join(inbox, "ready.md");
  writeFileSync(ready, READY);
  run({
    label: "a sliced task is filed as #2 (Ready)",
    args: ["new", ready, "--status", "Ready", "--priority", "P1", "--size", "S", "--parent", "1"],
    exit: 0,
    out: "#2\n",
  });
  run({
    label: "the same title is refused while the task is open",
    args: ["new", ready],
    exit: 1,
    out: "task: #2 is open with the same title: Export the report as CSV\n",
  });
  run({
    label: "list shows both",
    args: ["list"],
    exit: 0,
    out: "#1  Backlog  -  -  Reports can be exported\n#2  Ready  P1  S  Export the report as CSV\n",
  });
  run({
    label: "show prints the fields, the file in the local folder and the body",
    args: ["show", "2"],
    exit: 0,
    includes: [
      "#2 Export the report as CSV\nstatus Ready, priority P1, size S, parent #1, created ",
      `\nfile: ${join(tasks, "2.md")}\n\n## Goal\n`,
    ],
  });
  run({
    label: "set changes priority and size",
    args: ["set", "1", "--priority", "P0", "--size", "M"],
    exit: 0,
    out: "#1  Backlog  P0  M  Reports can be exported\n",
  });
  run({
    label: "set refuses Ready for a requirement that is not sliced",
    args: ["set", "1", "--status", "Ready"],
    exit: 1,
    includes: ['task: #1 is not ready: section "## Goal" is missing\n'],
  });
  run({
    label: "Done is never set by hand",
    args: ["set", "2", "--status", "Done"],
    exit: 1,
    out: "task: Done is never set by hand; aletha task done sets it\n",
  });
  run({
    label: "In progress is never set by hand",
    args: ["set", "2", "--status", "In progress"],
    exit: 1,
    out: "task: In progress is never set by hand; aletha task start <N> sets it\n",
  });
  const record2 = JSON.parse(readFileSync(join(tasks, "2.json"), "utf8"));
  writeFileSync(
    join(tasks, "2.json"),
    JSON.stringify({ ...record2, status: "In progress", branch: "work/2-export" }),
  );
  run({
    label: "a started task's status is not set by hand",
    args: ["set", "2", "--status", "Backlog"],
    exit: 1,
    out: "task: #2 is In progress; use aletha task block or aletha task done\n",
  });
  writeFileSync(
    join(tasks, "2.json"),
    JSON.stringify({ ...record2, status: "Done", branch: "work/2-export" }),
  );
  run({
    label: "a Done task's status is not set by hand",
    args: ["set", "2", "--status", "Ready"],
    exit: 1,
    out: "task: #2 is Done; its status is not set by hand\n",
  });
  run({
    label: "block refuses a Done task",
    args: ["block", "2", "CSV or TSV?"],
    exit: 1,
    out: "task: #2 is Done\n",
  });
  writeFileSync(join(tasks, "2.json"), JSON.stringify(record2));
  run({
    label: "block asks for a decision before starting",
    args: ["block", "2", "CSV or TSV?"],
    exit: 0,
    out: "blocked: #2; the session can stop\n",
  });
  run({
    label: "list --status shows a task waiting for the human",
    args: ["list", "--status", "Backlog"],
    exit: 0,
    out: "#1  Backlog  P0  M  Reports can be exported\n#2  Backlog  P1  S  Export the report as CSV  (waits for you)\n",
  });
  run({
    label: "set --status Ready answers the question",
    args: ["set", "2", "--status", "Ready"],
    exit: 0,
    out: "#2  Ready  P1  S  Export the report as CSV\n",
  });
  expectFiles(tasks, ["1.json", "1.md", "2.json", "2.md"]);
  expectClean(tree);
  driveRefusals({ run, tree, tasks, folder, home });
  driveStart({ run, tree, tasks, folder, home });
  driveInTree(home, ready);
}

function recordApproval(tree, home, folder, issue) {
  const result = spawnSync(process.execPath, [BIN, "review", "hash"], {
    cwd: tree,
    encoding: "utf8",
    env: { ...ENV, ALETHA_HOME: home },
  });
  console.log(`$ aletha review hash\n${result.stdout}${result.stderr}exit ${result.status}`);
  if (result.status !== 0 || !/^[a-f0-9]{64}\n$/.test(result.stdout)) {
    throw new DriveFailure("expected the task change key");
  }
  writeFileSync(
    join(folder, `.aletha/evidence/${issue}/review.json`),
    JSON.stringify({
      schema: 1,
      issue,
      reviewer: "second agent",
      verdict: "approve",
      changedHash: result.stdout.trim(),
      findings: [],
    }),
  );
}

/** The local tracker can also live in the repository. Its own writes must not block a repeat. */
function driveInTree(home, ready) {
  const tree = join(makeTempDir(), "tracked");
  mkdirSync(join(tree, ".aletha"), { recursive: true });
  initRepo(tree, []);
  copyFileSync(join(FIXTURES, LOCAL_POLICY), join(tree, ".aletha/policy.json"));
  const checks = [
    { id: "policy", run: "test -f .aletha/policy.json" },
    { id: "evidence", use: "aletha/evidence" },
    { id: "review", use: "aletha/review" },
  ];
  writeFileSync(join(tree, ".aletha/gate.json"), JSON.stringify({ schema: 1, checks }));
  git(["add", "-A"], tree);
  git(["commit", "-q", "-m", "policy"], tree);
  const run = (spec) => expectTask({ cwd: tree, home, ...spec, exit: 0 });
  run({ label: "file in the repository", args: ["new", ready, "--status", "Ready"], out: "#1\n" });
  run({
    label: "start with task files in the tree",
    args: ["start", "1"],
    includes: ["started: #1"],
  });
  writeFileSync(join(tree, "export.js"), "export const rows = 1;\n");
  git(["add", "export.js"], tree);
  git(["commit", "-qm", "export"], tree);
  const result = spawnSync(
    process.execPath,
    [BIN, "evidence", "run", "P1", "check policy", "--", "test -f .aletha/policy.json"],
    { cwd: tree, encoding: "utf8", env: { ...ENV, ALETHA_HOME: home } },
  );
  process.stdout.write(result.stdout + result.stderr);
  if (result.status !== 0) throw new DriveFailure("could not capture the in-tree proof");
  recordApproval(tree, home, tree, 1);
  for (const label of [
    "finish with evidence in the tree",
    "repeat with a Done record in the tree",
  ]) {
    run({ label, args: ["done"], includes: ["✔ P1", "verified: #1", "1 proof(s), gate green"] });
  }
}

/** Every command refuses a half-written or foreign store, another tracker, and a folder outside git. */
function driveRefusals({ run, tree, tasks, folder, home }) {
  const broken = [
    ["3.md", "# Half written\n", "a body without its record", "has no record 3.json"],
    ["3.json", "{}", "a record without its body", "has no body 3.md"],
    [
      "notes.txt",
      "",
      "a folder entry that is no task file",
      "not a task file (<N>.md or <N>.json)",
    ],
  ];
  // Every command reads the whole folder, so each refuses a broken store the same way.
  const file = join(makeTempDir(), "new.md");
  writeFileSync(file, "# Another\n");
  const commands = [["list"], ["show", "1"], ["set", "1", "--size", "L"], ["new", file]];
  for (const [name, text, what, problem] of broken) {
    writeFileSync(join(tasks, name), text);
    for (const args of commands) {
      run({
        label: `${what} is refused (${args[0]})`,
        args,
        exit: 1,
        out: `task: ${join(tasks, name)}: ${problem}\n`,
      });
    }
    rmSync(join(tasks, name));
  }
  // Root ignores file modes, so as root the file stays readable and the case says nothing.
  if (process.getuid?.() === 0)
    console.log("## a task file that cannot be read: skipped as root\n");
  else {
    chmodSync(join(tasks, "1.md"), 0o000);
    for (const args of commands) {
      run({
        label: `a task file that cannot be read is refused (${args[0]})`,
        args,
        exit: 1,
        includes: [`task: ${join(tasks, "1.md")}: cannot be read: EACCES`],
      });
    }
    chmodSync(join(tasks, "1.md"), 0o644);
  }
  expectFiles(tasks, ["1.json", "1.md", "2.json", "2.md"]);
  const record1 = readFileSync(join(tasks, "1.json"), "utf8");
  writeFileSync(join(tasks, "1.json"), record1.replace('"Backlog"', '"Blocked"'));
  run({
    label: "a record that does not parse is refused",
    args: ["list"],
    exit: 1,
    out: `task: ${join(tasks, "1.json")}: status: must be one of Backlog, Ready, In progress, Done\n`,
  });
  writeFileSync(join(tasks, "1.json"), record1);

  const policy = readFileSync(join(folder, ".aletha/policy.json"), "utf8");
  writeFileSync(join(folder, ".aletha/policy.json"), "{");
  run({
    label: "a policy that cannot be read is refused",
    args: ["list"],
    exit: 1,
    includes: [`task: cannot read the policy ${join(folder, ".aletha/policy.json")}: `],
  });
  writeFileSync(join(folder, ".aletha/policy.json"), policy);

  mkdirSync(join(tree, ".aletha"));
  copyFileSync(join(FIXTURES, TRACKED_POLICY), join(tree, ".aletha/policy.json"));
  run({
    label: "a repository whose tracker is not local is told so",
    args: ["list"],
    exit: 1,
    out: "task: this repository's tracker is github-labels; aletha task works on the local tracker\n",
  });
  rmSync(join(tree, ".aletha"), { recursive: true });
  expectClean(tree);

  // The CLI names its working directory as the process sees it: the real path.
  const outside = realpathSync(makeTempDir());
  expectTask({
    label: "a folder outside git is refused",
    cwd: outside,
    home,
    args: ["list"],
    exit: 1,
    out: `task: not in a git work tree: ${outside}\n`,
  });
}

/** Asserts that `tree` has `branch` checked out. */
function expectHead(tree, branch) {
  const head = spawnSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
    cwd: tree,
    encoding: "utf8",
    env: ENV,
  }).stdout.trim();
  console.log(`HEAD: ${head}\n`);
  if (head !== branch) throw new DriveFailure(`expected ${branch} checked out, found ${head}`);
}

function driveBlock({ run, tree, folder, branch }) {
  const marker = join(folder, ".aletha/.cache/blocked-2");
  run({
    label: "block refuses an unknown task",
    args: ["block", "9", "CSV or TSV?"],
    exit: 1,
    out: "task: there is no task #9\n",
  });
  for (const question of ["  ", "CSV\nor TSV?", "CSV\u0085or TSV?"]) {
    run({
      label: "block refuses blank questions, line breaks and control characters",
      args: ["block", "2", question],
      exit: 1,
      out: "task: the question must be one non-blank line without control characters except tabs\n",
    });
  }
  if (existsSync(marker)) throw new DriveFailure("unexpected marker before block");
  run({
    label: "block hands over the started task",
    args: ["block", "2", "CSV or TSV?"],
    exit: 0,
    out: "blocked: #2; the session can stop\n",
  });
  if (!existsSync(marker)) throw new DriveFailure("block left no marker in the local folder");
  run({
    label: "next lists the question while the task waits",
    args: ["next"],
    exit: 0,
    includes: ["waiting: #2 Export the report as CSV: CSV or TSV?\n"],
  });
  git(["switch", "-q", "main"], tree);
  run({
    label: "Ready answers the block and removes the marker",
    args: ["set", "2", "--status", "Ready"],
    exit: 0,
    out: "#2  Ready  P1  S  Export the report as CSV\n",
  });
  if (existsSync(marker)) throw new DriveFailure("Ready left the blocked marker behind");
  writeFileSync(marker, "");
  run({
    label: "start clears a stale marker and resumes the answered task on its existing branch",
    args: ["start", "2"],
    exit: 0,
    includes: [`resumed: #2 on ${branch}\n`],
  });
  if (existsSync(marker)) throw new DriveFailure("start left a stale blocked marker behind");
  expectHead(tree, branch);
}

/** `next` picks the work; `start` refuses, opens the branch from the base, and resumes. */
function driveStart({ run, tree, tasks, folder, home }) {
  const prefix = JSON.parse(readFileSync(join(FIXTURES, LOCAL_POLICY), "utf8")).branchPrefix;
  const branch = `${prefix}2-export-the-report-as-csv`;
  const criteria = join(folder, ".aletha/evidence/2/criteria.json");
  run({
    label: "next offers the Ready task, not the groomed requirement",
    args: ["next"],
    exit: 0,
    out: "start: #2 Export the report as CSV\n",
  });
  const record2 = readFileSync(join(tasks, "2.json"), "utf8");
  const waiting = { needsHuman: true, question: "CSV or TSV?" };
  writeFileSync(
    join(tasks, "2.json"),
    JSON.stringify({ ...JSON.parse(record2), ...waiting, parent: null }),
  );
  run({
    label: "next grooms the requirement nobody sliced, and lists the task waiting for the human",
    args: ["next"],
    exit: 0,
    out: "groom: #1 Reports can be exported\nwaiting: #2 Export the report as CSV: CSV or TSV?\n",
  });
  writeFileSync(join(tasks, "2.json"), JSON.stringify({ ...JSON.parse(record2), ...waiting }));
  run({
    label: "next has nothing to do when the only Ready task waits for the human",
    args: ["next"],
    exit: 0,
    out: "nothing to do\nwaiting: #2 Export the report as CSV: CSV or TSV?\n",
  });
  writeFileSync(join(tasks, "2.json"), record2);
  run({
    label: "start refuses an unknown task",
    args: ["start", "9"],
    exit: 1,
    out: "task: there is no task #9\n",
  });
  const blocked = join(makeTempDir(), "blocked.md");
  writeFileSync(
    blocked,
    READY.replace("Export the report", "Import the report").replace("\nnone\n", "\n#2\n"),
  );
  run({
    label: "a task blocked by #2 is filed as #3",
    args: ["new", blocked, "--status", "Ready"],
    exit: 0,
    out: "#3\n",
  });
  run({
    label: "start refuses a task whose blocker is not Done",
    args: ["start", "3"],
    exit: 1,
    out: "task: #3 is blocked by #2 (Ready); each must be Done first\n",
  });
  run({
    label: "start refuses a Backlog task",
    args: ["start", "1"],
    exit: 1,
    out: "task: #1 cannot be started: it is Backlog; set it Ready first\n",
  });
  writeFileSync(join(tree, "notes.txt"), "draft\n");
  run({
    label: "start refuses a dirty work tree",
    args: ["start", "2"],
    exit: 1,
    out: "task: the work tree has uncommitted changes (notes.txt); commit or stash them first\n",
  });
  rmSync(join(tree, "notes.txt"));
  expectHead(tree, "main");
  if (existsSync(criteria)) throw new DriveFailure("a refused start froze the criteria");

  run({
    label: "start opens the branch from the policy's base and freezes the criteria",
    args: ["start", "2"],
    exit: 0,
    includes: [`criteria frozen now: `, ` (${criteria})\nstarted: #2 on ${branch}\n`],
  });
  expectHead(tree, branch);
  const frozen = readFileSync(criteria, "utf8");
  console.log(`${criteria}:\n${frozen}`);
  run({
    label: "next continues the started task",
    args: ["next"],
    exit: 0,
    out: `continue: #2 Export the report as CSV (${branch})\n`,
  });
  run({
    label: "start refuses another task while the WIP limit is reached",
    args: ["start", "3"],
    exit: 1,
    out: "task: #3 is blocked by #2 (In progress); each must be Done first\ntask: the WIP limit (wip.maxInProgress 1) is reached by #2; finish one first\n",
  });
  git(["switch", "-q", "main"], tree);
  run({
    label: "a second start resumes the task on its branch",
    args: ["start", "2"],
    exit: 0,
    includes: [`resumed: #2 on ${branch}\n`],
  });
  expectHead(tree, branch);
  driveBlock({ run, tree, folder, branch });
  if (readFileSync(criteria, "utf8") !== frozen) {
    throw new DriveFailure("resuming the task changed its frozen criteria");
  }

  writeFileSync(join(tree, "src/export.js"), "export const rows = 1;\n");
  git(["add", "-A"], tree);
  git(["commit", "-q", "-m", "export"], tree);
  run({
    label: "done requires a run for each criterion",
    args: ["done"],
    exit: 1,
    includes: ["aletha evidence run P1"],
  });
  const proof = spawnSync(
    process.execPath,
    [
      BIN,
      "evidence",
      "run",
      "P1",
      "the export works",
      "--",
      'if test -f "$ALETHA_HOME/write"; then touch output.csv; fi; grep -q "rows = 1" src/export.js && test ! -f "$ALETHA_HOME/fail"',
    ],
    { cwd: tree, encoding: "utf8", env: { ...ENV, ALETHA_HOME: home } },
  );
  console.log("## evidence run on the task branch");
  process.stdout.write(proof.stdout + proof.stderr);
  const bundle = join(folder, ".aletha/evidence/2/evidence.json");
  if (proof.status !== 0 || !existsSync(bundle)) {
    throw new DriveFailure(`evidence run did not record P1 in ${bundle}`);
  }
  console.log(`recorded: ${bundle}\nok\n`);
  driveDone({ run, home, folder, tree, tasks, branch });
  expectFiles(tasks, ["1.json", "1.md", "2.json", "2.md", "3.json", "3.md"]);
  expectClean(tree);
}

function driveDone({ run, home, folder, tree, tasks, branch }) {
  const args = ["done"];
  const file = join(tasks, "2.md");
  writeFileSync(file, READY.replace("one row per entry", "one row per item"));
  const output = join(tree, "output.csv");
  writeFileSync(output, "draft");
  run({
    label: "done refuses a dirty tree before checking criteria",
    args,
    exit: 1,
    includes: ["output.csv", "commit"],
  });
  rmSync(output);
  run({
    label: "done refuses unexplained changes",
    args,
    exit: 1,
    includes: ["frozen ", "live ", "--criteria-changed"],
  });
  const fail = join(home, "fail");
  writeFileSync(fail, "");
  run({
    label: "done records the explanation but refuses a failing re-run",
    args: [...args, "--criteria-changed", "match the item terminology"],
    exit: 1,
    includes: ["proof re-run failed: P1"],
  });
  rmSync(fail);
  const frozen = JSON.parse(readFileSync(join(folder, ".aletha/evidence/2/criteria.json"), "utf8"));
  const [change] = frozen.changes;
  if (
    frozen.changes.length !== 1 ||
    !frozen.criteria.includes("one row per item") ||
    frozen.hash !== createHash("sha256").update(frozen.criteria).digest("hex") ||
    change.hash !== frozen.hash ||
    !/^\d{4}-\d{2}-\d{2}$/.test(change.at) ||
    change.reason !== "match the item terminology"
  )
    throw new DriveFailure("done did not record the changed criteria, date, hash and reason");
  console.log(`criteria changed: ${JSON.stringify(change)}`);
  const write = join(home, "write");
  writeFileSync(write, "");
  run({
    label: "done names the proof that changed the tree",
    args,
    exit: 1,
    includes: ["P1 changed the work tree (output.csv)"],
  });
  rmSync(write);
  rmSync(output);
  const checks = [
    { id: "source", phase: "static", run: "test -f src/export.js" },
    { id: "accept", phase: "exec", run: 'test -f "$ALETHA_HOME/approved"' },
  ];
  writeFileSync(join(folder, ".aletha/gate.json"), JSON.stringify({ schema: 1, checks }));
  run({
    label: "done reports the whole red gate",
    args,
    exit: 1,
    includes: ["✔ source", "gate: RED (accept)"],
  });
  run({
    label: "a refusal leaves the task In progress",
    args: ["list", "--status", "In progress"],
    exit: 0,
    includes: ["#2  In progress"],
  });
  writeFileSync(join(home, "approved"), "");
  checks.push({ id: "review", use: "aletha/review" });
  writeFileSync(join(folder, ".aletha/gate.json"), JSON.stringify({ schema: 1, checks }));
  const review = join(folder, ".aletha/evidence/2/review.json");
  run({
    label: "done requires a review for code",
    args,
    exit: 1,
    includes: [`${review} is missing`, "review-task", "gate: RED (review)"],
  });
  run({
    label: "no review leaves the task In progress",
    args: ["list", "--status", "In progress"],
    exit: 0,
    includes: ["#2  In progress"],
  });
  recordApproval(tree, home, folder, 2);
  for (const label of ["done verifies", "done verifies again"]) {
    run({
      label,
      args,
      exit: 0,
      includes: [
        "✔ P1",
        `verified: #2 on ${branch}: 1 proof(s), gate green\nnext: the branch is local and unmerged; push it the way your team does\n`,
      ],
    });
    expectHead(tree, branch);
  }
  run({
    label: "done closes the only child and its parent",
    args: ["list", "--status", "Done"],
    exit: 0,
    includes: ["#1  Done", "#2  Done"],
  });
}
