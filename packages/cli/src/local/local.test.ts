import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { configureScratchGit, initScratchGit, runCli } from "../testing/index.ts";
import { LocalError, localFolder, stateRoot } from "./folder.ts";

/** Tests here run git as a child process. */
const SLOW = { timeout: 30_000 };

// Inherited GIT_* variables (a calling hook's GIT_DIR) would point git at this repo, and an
// inherited ALETHA_HOME at the caller's local folders.
const ENV = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_") && key !== "ALETHA_HOME"),
  ),
  GIT_AUTHOR_NAME: "aletha-test",
  GIT_AUTHOR_EMAIL: "aletha-test@example.invalid",
  GIT_COMMITTER_NAME: "aletha-test",
  GIT_COMMITTER_EMAIL: "aletha-test@example.invalid",
};

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-local-")));
  dirs.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    env: ENV,
  });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
}

/** A git repository in the folder `name` of a temp dir, with one commit on `main`. */
function repo(name = "app"): string {
  const tree = join(temp(), name);
  mkdirSync(join(tree, "src"), { recursive: true });
  writeFileSync(join(tree, "src/main.ts"), "export {};\n");
  initScratchGit({ cwd: tree, env: ENV, quiet: true, branch: "main" });
  git(tree, "add", "-A");
  git(tree, "commit", "-q", "-m", "base");
  return tree;
}

function writePolicy(folder: string, text = "{}"): void {
  mkdirSync(join(folder, ".aletha"), { recursive: true });
  writeFileSync(join(folder, ".aletha/policy.json"), text);
}

function hex(commonDir: string): string {
  return createHash("sha256").update(commonDir).digest("hex").slice(0, 8);
}

describe("localFolder", () => {
  it(
    "is <ALETHA_HOME>/<name>-<8 hex of the common dir>, the same from a subfolder and a linked work tree",
    SLOW,
    () => {
      const tree = repo();
      const home = temp();
      const env = { ...ENV, ALETHA_HOME: home };
      const expected = join(home, `app-${hex(join(tree, ".git"))}`);
      expect(localFolder(tree, { env })).toBe(expected);
      expect(localFolder(join(tree, "src"), { env })).toBe(expected);
      const linked = join(temp(), "other-name");
      git(tree, "worktree", "add", "-q", "-b", "feature", linked);
      expect(localFolder(linked, { env })).toBe(expected);
      expect(existsSync(expected)).toBe(false);
    },
  );

  it(
    "defaults to <home>/.aletha and replaces characters outside A-Za-z0-9._- in the name",
    SLOW,
    () => {
      const tree = repo("my app+v2");
      const home = temp();
      const folder = localFolder(tree, { env: ENV, home });
      expect(folder).toBe(join(home, ".aletha", `my-app-v2-${hex(join(tree, ".git"))}`));
    },
  );

  it("names a work tree of a bare repository after the common dir without .git", SLOW, () => {
    const bare = join(temp(), "foo.git");
    git(repo(), "clone", "-q", "--bare", ".", bare);
    configureScratchGit({ cwd: bare, env: ENV, bare: true });
    expect(git(bare, "rev-parse", "--is-bare-repository").trim()).toBe("true");
    const linked = join(temp(), "checkout");
    git(bare, "worktree", "add", "-q", linked, "main");
    const home = temp();
    expect(localFolder(linked, { env: { ...ENV, ALETHA_HOME: home } })).toBe(
      join(home, `foo-${hex(bare)}`),
    );
  });

  it("ignores the caller's GIT_DIR", SLOW, () => {
    const tree = repo();
    const other = repo("other");
    const env = { ...ENV, ALETHA_HOME: "/h", GIT_DIR: join(other, ".git") };
    expect(localFolder(tree, { env })).toBe(join("/h", `app-${hex(join(tree, ".git"))}`));
  });

  it("refuses a folder outside git and a relative ALETHA_HOME", SLOW, () => {
    const outside = temp();
    expect(() => localFolder(outside, { env: { ...ENV, ALETHA_HOME: "/h" } })).toThrow(
      new LocalError(`not in a git work tree: ${outside}`),
    );
    expect(() => localFolder(repo(), { env: { ...ENV, ALETHA_HOME: "relative/home" } })).toThrow(
      new LocalError('ALETHA_HOME must be an absolute path, got "relative/home"'),
    );
  });
});

describe("stateRoot", () => {
  it(
    "is the work tree with a policy, else the local folder with one, else the work tree",
    SLOW,
    () => {
      const tree = repo();
      const env = { ...ENV, ALETHA_HOME: temp() };
      const folder = localFolder(tree, { env });
      expect(stateRoot(tree, { env })).toBe(tree);
      writePolicy(folder, "not json");
      expect(stateRoot(tree, { env })).toBe(folder);
      writePolicy(tree);
      expect(stateRoot(tree, { env })).toBe(tree);
    },
  );

  it("does not ask git or read ALETHA_HOME when the work tree holds the policy", () => {
    const tree = temp();
    writePolicy(tree);
    expect(stateRoot(tree, { env: { ...ENV, ALETHA_HOME: "relative" } })).toBe(tree);
  });
});

describe("aletha local path", () => {
  it(
    "prints the local folder from the main and a linked work tree, and writes nothing",
    SLOW,
    () => {
      const tree = repo();
      const home = temp();
      const env = { ...ENV, ALETHA_HOME: home };
      const folder = localFolder(tree, { env });
      writePolicy(folder);
      const main = runCli(["local", "path"], { cwd: join(tree, "src"), env });
      expect(main).toMatchObject({ status: 0, output: `${folder}\n` });
      const linked = join(temp(), "linked");
      git(tree, "worktree", "add", "-q", "-b", "feature", linked);
      expect(runCli(["local", "path", "--root", linked], { env })).toMatchObject({
        status: 0,
        output: `${folder}\n`,
      });
      expect(git(tree, "status", "--porcelain")).toBe("");
    },
  );

  it("says why there is no local folder in use, creating none", SLOW, () => {
    const tree = repo();
    const home = join(temp(), "home");
    const env = { ...ENV, ALETHA_HOME: home };
    const folder = localFolder(tree, { env });
    expect(runCli(["local", "path"], { cwd: tree, env })).toMatchObject({
      status: 1,
      output: `local: this repository has no local folder (${folder}); create it with aletha init --local\n`,
    });
    expect(existsSync(home)).toBe(false);
    writePolicy(tree);
    expect(runCli(["local", "path"], { cwd: tree, env })).toMatchObject({
      status: 1,
      output:
        "local: this repository keeps its Aletha files in its work tree (.aletha/policy.json)\n",
    });
  });

  it("refuses a folder outside git and a relative ALETHA_HOME", SLOW, () => {
    const outside = temp();
    expect(
      runCli(["local", "path", "--root", outside], { env: { ...ENV, ALETHA_HOME: "/h" } }),
    ).toMatchObject({ status: 1, output: `local: not in a git work tree: ${outside}\n` });
    const tree = repo();
    writePolicy(tree);
    expect(
      runCli(["local", "path"], { cwd: tree, env: { ...ENV, ALETHA_HOME: "relative/home" } }),
    ).toMatchObject({
      status: 1,
      output: 'local: ALETHA_HOME must be an absolute path, got "relative/home"\n',
    });
  });
});
