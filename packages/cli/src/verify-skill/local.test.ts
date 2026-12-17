import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { initScratchGit, runCli } from "../testing/index.ts";

/** Tests here run git as a child process. */
const SLOW = { timeout: 30_000 };
const FIXTURE = resolve(import.meta.dirname, "../../../../fixtures/verify-skill/verify-ok");
const GENERATOR = ".agents/skills/create-verification-skill";

// Inherited GIT_* variables would point git at this repo, an inherited ALETHA_HOME at the
// caller's local folders.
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
  process.exitCode = undefined;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-verify-local-")));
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

/**
 * A git repository `app` with one commit and no Aletha files, and its local folder under a temp
 * `ALETHA_HOME`, made by hand (no `init --local` yet) with a policy, so it is the state root.
 */
function localRepo(): { tree: string; folder: string; env: NodeJS.ProcessEnv } {
  const tree = join(temp(), "app");
  mkdirSync(join(tree, "src"), { recursive: true });
  writeFileSync(join(tree, "src/main.ts"), "export {};\n");
  initScratchGit({ cwd: tree, env: ENV, quiet: true, branch: "main" });
  git(tree, "add", "-A");
  git(tree, "commit", "-q", "-m", "base");
  const home = temp();
  const hash = createHash("sha256").update(join(tree, ".git")).digest("hex").slice(0, 8);
  const folder = join(home, `app-${hash}`);
  mkdirSync(join(folder, ".aletha"), { recursive: true });
  writeFileSync(join(folder, ".aletha/policy.json"), "{}\n");
  return { tree, folder, env: { ...ENV, ALETHA_HOME: home } };
}

function aletha(cwd: string, env: NodeJS.ProcessEnv, ...args: string[]) {
  const result = runCli(args, { cwd, env });
  return { code: result.status, out: result.output };
}

describe("aletha verify in the local folder", () => {
  it(
    "verify new and verify install write into the local folder, named by its absolute path, and leave the work tree clean",
    SLOW,
    () => {
      const { tree, folder, env } = localRepo();
      const skill = join(folder, ".agents/skills/verify-demo");
      expect(aletha(join(tree, "src"), env, "verify", "new", "demo")).toEqual({
        code: 0,
        out: `created: ${skill} (3 files)\n`,
      });
      expect(existsSync(join(skill, "app.mjs"))).toBe(true);
      const installed = aletha(tree, env, "verify", "install");
      expect(installed.code).toBe(0);
      expect(installed.out).toMatch(
        new RegExp(`^installed: ${join(folder, GENERATOR)} \\(\\d+ files\\)\\n$`),
      );
      expect(existsSync(join(folder, GENERATOR, "SKILL.md"))).toBe(true);
      expect(readdirSync(tree).sort()).toEqual([".git", "src"]);
      expect(git(tree, "status", "--porcelain")).toBe("");
    },
  );

  it(
    "names the local folder's skill in the refusal of an existing one, and --root keeps its meaning",
    SLOW,
    () => {
      const { tree, folder, env } = localRepo();
      expect(aletha(tree, env, "verify", "new", "demo").code).toBe(0);
      expect(aletha(tree, env, "verify", "new", "demo")).toEqual({
        code: 1,
        out: `verify new: ${join(folder, ".agents/skills/verify-demo")} already exists; nothing written (remove the folder or pick another name)\n`,
      });
      expect(aletha(tree, env, "verify", "install").code).toBe(0);
      expect(aletha(tree, env, "verify", "install")).toEqual({
        code: 1,
        out: `verify install: ${join(folder, GENERATOR)} already exists; nothing written (remove it to install the generator again)\n`,
      });
      expect(aletha(tree, env, "verify", "new", "other", "--root", ".")).toEqual({
        code: 0,
        out: "created: .agents/skills/verify-other (3 files)\n",
      });
      expect(existsSync(join(tree, ".agents/skills/verify-other/app.mjs"))).toBe(true);
    },
  );

  it("verify list takes the local folder's only verify skill", SLOW, () => {
    const { tree, folder, env } = localRepo();
    const where = join(folder, ".agents/skills");
    expect(aletha(tree, env, "verify", "list")).toEqual({
      code: 1,
      out: `verify list: no verify skill in ${where}; pass --skill <dir>\n`,
    });
    cpSync(FIXTURE, join(where, "verify-ok"), { recursive: true });
    expect(aletha(join(tree, "src"), env, "verify", "list")).toEqual({
      code: 0,
      out: "counter\tdraft\n",
    });
  });

  it("refuses a relative ALETHA_HOME in a repository without Aletha files", SLOW, () => {
    const { tree, env } = localRepo();
    const relative = { ...env, ALETHA_HOME: "relative/home" };
    const refusal = 'ALETHA_HOME must be an absolute path, got "relative/home"\n';
    expect(aletha(tree, relative, "verify", "new", "demo")).toEqual({
      code: 1,
      out: `verify new: ${refusal}`,
    });
    expect(aletha(tree, relative, "verify", "install")).toEqual({
      code: 1,
      out: `verify install: ${refusal}`,
    });
    expect(aletha(tree, relative, "verify", "list")).toEqual({
      code: 1,
      out: `verify list: ${refusal}`,
    });
    expect(git(tree, "status", "--porcelain")).toBe("");
  });

  it("works in the working directory when the work tree holds the policy", SLOW, () => {
    const { tree, folder, env } = localRepo();
    mkdirSync(join(tree, ".aletha"));
    writeFileSync(join(tree, ".aletha/policy.json"), "{}\n");
    expect(aletha(tree, env, "verify", "new", "demo")).toEqual({
      code: 0,
      out: "created: .agents/skills/verify-demo (3 files)\n",
    });
    expect(existsSync(join(tree, ".agents/skills/verify-demo/app.mjs"))).toBe(true);
    expect(existsSync(join(folder, ".agents"))).toBe(false);
  });
});
