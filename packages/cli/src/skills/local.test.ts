import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { initScratchGit, runCli } from "../testing/index.ts";

/** Tests here run git as a child process. */
const SLOW = { timeout: 30_000 };
const VALID = "---\nname: alpha\ndescription: Does work. Use when asked.\n---\n\n# Alpha\n";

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
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-skills-local-")));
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
 * `ALETHA_HOME`, made by hand with a policy and the skill `alpha`, so it is the state root.
 */
function localRepo(): { tree: string; skills: string; env: NodeJS.ProcessEnv } {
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
  const skills = join(folder, ".agents/skills");
  mkdirSync(join(skills, "alpha"), { recursive: true });
  writeFileSync(join(skills, "alpha/SKILL.md"), VALID);
  return { tree, skills, env: { ...ENV, ALETHA_HOME: home } };
}

function lint(cwd: string, env: NodeJS.ProcessEnv, ...args: string[]) {
  const result = runCli(["skills", "lint", ...args], { cwd, env });
  return { code: result.status, out: result.output };
}

describe("aletha skills lint in the local folder", () => {
  it("lints the local folder's skills from anywhere in the work tree", SLOW, () => {
    const { tree, env } = localRepo();
    expect(lint(join(tree, "src"), env)).toEqual({ code: 0, out: "skills ok: 1 skill(s)\n" });
    expect(git(tree, "status", "--porcelain")).toBe("");
  });

  it("refuses a misnamed skill there, naming its file by the absolute path", SLOW, () => {
    const { tree, skills, env } = localRepo();
    mkdirSync(join(skills, "beta"));
    writeFileSync(join(skills, "beta/SKILL.md"), VALID);
    expect(lint(tree, env)).toEqual({
      code: 1,
      out: [
        `${skills}/beta/SKILL.md: \`name\` "alpha" must equal the folder name "beta"`,
        "skills lint: 1 finding(s) in 2 skill(s)",
        "",
      ].join("\n"),
    });
  });

  it("refuses a skill linked out of the local folder", SLOW, () => {
    const { tree, skills, env } = localRepo();
    symlinkSync(join(tree, "src"), join(skills, "outside"));
    const { code, out } = lint(tree, env);
    expect(code).toBe(1);
    expect(out).toContain(`${skills}/outside: symlink to ${join(tree, "src")} points out of`);
  });

  it("refuses a relative ALETHA_HOME in a repository without Aletha files", SLOW, () => {
    const { tree, env } = localRepo();
    expect(lint(tree, { ...env, ALETHA_HOME: "relative/home" })).toEqual({
      code: 1,
      out: 'skills lint: ALETHA_HOME must be an absolute path, got "relative/home"\n',
    });
  });

  it(
    "keeps the work tree's skills when it holds the policy, and a directory argument",
    SLOW,
    () => {
      const { tree, env } = localRepo();
      mkdirSync(join(tree, ".agents/skills/gamma"), { recursive: true });
      writeFileSync(join(tree, ".agents/skills/gamma/SKILL.md"), VALID);
      const finding =
        '.agents/skills/gamma/SKILL.md: `name` "alpha" must equal the folder name "gamma"\nskills lint: 1 finding(s) in 1 skill(s)\n';
      expect(lint(tree, env, ".agents/skills")).toEqual({ code: 1, out: finding });
      mkdirSync(join(tree, ".aletha"));
      writeFileSync(join(tree, ".aletha/policy.json"), "{}\n");
      expect(lint(tree, env)).toEqual({ code: 1, out: finding });
    },
  );
});
