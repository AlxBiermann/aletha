// Driver of features/task.md: `aletha task new|list|show|set`. Contract: ../SKILL.md.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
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
  const key = createHash("sha256")
    .update(realpathSync(join(tree, ".git")))
    .digest("hex");
  const folder = join(home, `app-${key.slice(0, 8)}`);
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
  expectFiles(tasks, ["1.json", "1.md", "2.json", "2.md"]);
  expectClean(tree);

  writeFileSync(join(tasks, "3.md"), "# Half written\n");
  run({
    label: "a body without its record is refused by every command",
    args: ["list"],
    exit: 1,
    out: `task: ${join(tasks, "3.md")}: has no record 3.json\n`,
  });
  rmSync(join(tasks, "3.md"));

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
}
