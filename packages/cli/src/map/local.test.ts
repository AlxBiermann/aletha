import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { initScratchGit, runCli } from "../testing/index.ts";

const FEATURE_REPO = resolve(import.meta.dirname, "../../../../fixtures/feature-map/repo");
const MAPS = ".agents/skills/verify-demo/features";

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

/** Tests here run git as a child process. */
const SLOW = { timeout: 30_000 };

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-map-local-")));
  dirs.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): void {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    env: ENV,
  });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
}

/**
 * A git work tree `app` with the sources of `fixtures/feature-map/repo` and no Aletha file,
 * committed on `main`, and its local folder under a temp `ALETHA_HOME`, made by hand with a policy
 * and the feature maps of `verify-demo`, so the local folder is the state root.
 */
function localRepo(): { tree: string; folder: string; env: NodeJS.ProcessEnv } {
  const tree = join(temp(), "app");
  cpSync(join(FEATURE_REPO, "src"), join(tree, "src"), { recursive: true });
  initScratchGit({ cwd: tree, env: ENV, quiet: true, branch: "main" });
  git(tree, "add", "-A");
  git(tree, "commit", "-q", "-m", "base");
  const home = temp();
  const hash = createHash("sha256").update(join(tree, ".git")).digest("hex").slice(0, 8);
  const folder = join(home, `app-${hash}`);
  mkdirSync(join(folder, ".aletha"), { recursive: true });
  writeFileSync(join(folder, ".aletha/policy.json"), "{}\n");
  cpSync(join(FEATURE_REPO, MAPS), join(folder, MAPS), { recursive: true });
  return { tree, folder, env: { ...ENV, ALETHA_HOME: home } };
}

function aletha(cwd: string, env: NodeJS.ProcessEnv, ...args: string[]) {
  const result = runCli(args, { cwd, env });
  return { code: result.status, out: result.output };
}

describe("aletha map in local mode", () => {
  it("local mode: map drift is refused, saying the maps are not in git", SLOW, () => {
    const { tree, folder, env } = localRepo();
    appendFileSync(join(tree, "src/greet/index.js"), "// changed\n");
    expect(aletha(join(tree, "src"), env, "map", "drift", "--base", "main")).toEqual({
      code: 1,
      out: `map drift: not part of local mode: the feature maps are in the local folder (${folder}), not in git, so a diff cannot show whether they changed with the code; local mode has no drift check\n`,
    });
  });

  it(
    "local mode: map lint --root lints the local folder's maps, naming each by its path there",
    SLOW,
    () => {
      const { tree, folder, env } = localRepo();
      expect(aletha(tree, env, "map", "lint", "--root", folder)).toEqual({
        code: 0,
        out: "map lint ok: 1 file(s)\n",
      });
      appendFileSync(join(folder, MAPS, "greet.md"), "TODO\n");
      const red = aletha(tree, env, "map", "lint", "--root", folder);
      expect(red.code).toBe(1);
      expect(red.out).toContain(`${folder}/${MAPS}/greet.md:`);
      expect(aletha(tree, env, "map", "lint", "--root", folder, MAPS).out).toContain(
        `${folder}/${MAPS}/greet.md:`,
      );
      const absolute = join(folder, MAPS);
      expect(aletha(tree, env, "map", "lint", "--root", tree, absolute).out).toContain(
        `${absolute}/greet.md:`,
      );
      expect(aletha(tree, env, "map", "lint", "--root", tree)).toEqual({
        code: 1,
        out: `map lint: no feature-map files in ${tree}/.agents/skills/verify-*/features\n`,
      });
    },
  );
});
