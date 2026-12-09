// Driver of features/local.md: `aletha local path`. Contract: ../SKILL.md.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BIN, DriveFailure, ENV, FIXTURES, git, initRepo, makeTempDir } from "../scripts/drive.mjs";

const POLICY = "policy/valid/.aletha/policy.json";

export const fixtures = [POLICY];

/** Runs `aletha local path <args>` in `cwd` with `ALETHA_HOME=home`, prints it, asserts it. */
function expectPath({ label, cwd, home, args = [], exit, out: expected }) {
  const result = spawnSync(process.execPath, [BIN, "local", "path", ...args], {
    cwd,
    encoding: "utf8",
    env: { ...ENV, ALETHA_HOME: home },
  });
  if (result.error) throw result.error;
  const code = result.status ?? 1;
  const out = result.stdout + result.stderr;
  console.log(`## ${label}`);
  console.log(`$ ALETHA_HOME=${home} aletha local path ${args.join(" ")}  (cwd: ${cwd})`);
  process.stdout.write(out);
  console.log(`exit ${code}`);
  if (code !== exit || out !== expected) {
    throw new DriveFailure(`${label}: expected exit ${exit} and ${JSON.stringify(expected)}`);
  }
  console.log("ok\n");
}

/** The repository's `git status --porcelain`; a non-empty one fails the drive. */
function expectClean(tree) {
  const result = spawnSync("git", ["status", "--porcelain"], {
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

export default function drive() {
  const tree = join(makeTempDir(), "app");
  mkdirSync(join(tree, "src"), { recursive: true });
  writeFileSync(join(tree, "src/main.js"), "export {};\n");
  initRepo(tree, []);
  git(["add", "-A"], tree);
  git(["commit", "-q", "-m", "base"], tree);
  const home = join(makeTempDir(), "home");

  // The rule: `<ALETHA_HOME>/<folder name>-<first 8 hex of sha256(real path of the common dir)>`.
  const key = createHash("sha256")
    .update(realpathSync(join(tree, ".git")))
    .digest("hex");
  const folder = join(home, `app-${key.slice(0, 8)}`);
  expectPath({
    label: "a repository without a local folder is told how to create one",
    cwd: tree,
    home,
    exit: 1,
    out: `local: this repository has no local folder (${folder}); create it with aletha init --local\n`,
  });
  if (existsSync(home)) throw new DriveFailure(`local path created ${home}`);
  expectClean(tree);

  mkdirSync(join(folder, ".aletha"), { recursive: true });
  copyFileSync(join(FIXTURES, POLICY), join(folder, ".aletha/policy.json"));
  expectPath({
    label: "the main work tree prints its local folder",
    cwd: join(tree, "src"),
    home,
    exit: 0,
    out: `${folder}\n`,
  });
  const linked = join(makeTempDir(), "linked");
  git(["worktree", "add", "-q", "-b", "feature", linked], tree);
  expectPath({
    label: "a linked work tree prints the same folder",
    cwd: linked,
    home,
    exit: 0,
    out: `${folder}\n`,
  });
  expectPath({
    label: "a relative ALETHA_HOME is refused",
    cwd: tree,
    home: "relative/home",
    exit: 1,
    out: 'local: ALETHA_HOME must be an absolute path, got "relative/home"\n',
  });
  const outside = makeTempDir();
  expectPath({
    label: "a folder outside git is refused",
    cwd: tree,
    home,
    args: ["--root", outside],
    exit: 1,
    out: `local: not in a git work tree: ${outside}\n`,
  });
  expectClean(tree);

  mkdirSync(join(tree, ".aletha"));
  copyFileSync(join(FIXTURES, POLICY), join(tree, ".aletha/policy.json"));
  expectPath({
    label: "a work tree with its own policy keeps its files there",
    cwd: tree,
    home,
    exit: 1,
    out: "local: this repository keeps its Aletha files in its work tree (.aletha/policy.json)\n",
  });
  rmSync(join(tree, ".aletha"), { recursive: true });
  expectClean(tree);
}
