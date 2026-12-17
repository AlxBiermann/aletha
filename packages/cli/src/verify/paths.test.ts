import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { initScratchGit } from "../testing/index.ts";
import { cleanTemps, drive, tempDir, workspace } from "./drive-web-harness.ts";
import type { Workspace } from "./drive-web-harness.ts";
import { DriveWebError } from "./failure.ts";
import { artifactPath, baseDir, outDir } from "./paths.ts";

/** Tests here run git as a child process. */
const SLOW = { timeout: 30_000 };

const GIT_ENV = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_") && key !== "ALETHA_HOME"),
);

afterEach(cleanTemps);

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", env: GIT_ENV });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
}

/** The harness's layout with a real git repository at its top level. */
function repo(): Workspace {
  const ws = workspace();
  initScratchGit({ cwd: ws.top, env: GIT_ENV, quiet: true });
  return ws;
}

/** The local folder of the repository at `top` under `home`, by the rule of local-mode.md. */
function localFolderOf(home: string, top: string): string {
  const hash = createHash("sha256").update(join(top, ".git")).digest("hex").slice(0, 8);
  return join(home, `${basename(top)}-${hash}`);
}

function writePolicy(folder: string): void {
  mkdirSync(join(folder, ".aletha"), { recursive: true });
  writeFileSync(join(folder, ".aletha/policy.json"), "{}\n");
}

describe("the drive output folder", () => {
  it(
    "is under the local folder when that holds the policy, the printed path relative to it",
    SLOW,
    () => {
      const ws = repo();
      const home = tempDir();
      const folder = localFolderOf(home, ws.top);
      writePolicy(folder);
      const env = { ...GIT_ENV, ALETHA_HOME: home };
      const base = baseDir(ws.cwd, undefined, { env });
      expect(base).toBe(folder);
      const out = outDir(base, ws.cwd, "aletha", undefined);
      expect(out).toBe(join(folder, ".aletha/.cache/drive/aletha"));
      expect(artifactPath(base, join(out, "shot.png"))).toBe(
        ".aletha/.cache/drive/aletha/shot.png",
      );
    },
  );

  it(
    "is where a screenshot lands in local mode, and the work tree stays clean (local folder)",
    SLOW,
    () => {
      const ws = repo();
      const home = tempDir();
      const folder = localFolderOf(home, ws.top);
      writePolicy(folder);
      const shot = drive(ws, ["screenshot"], { env: { ALETHA_HOME: home } });
      expect(shot).toEqual({
        code: 0,
        out: "artifact: screenshot .aletha/.cache/drive/aletha/screenshot-1.png\n",
      });
      expect(existsSync(join(folder, ".aletha/.cache/drive/aletha/screenshot-1.png"))).toBe(true);
      expect(existsSync(join(ws.top, ".aletha"))).toBe(false);
      expect(git(ws.top, "status", "--porcelain")).toBe("");
    },
  );

  it("stays in the work tree when that holds the policy, even beside a local folder", SLOW, () => {
    const ws = repo();
    const home = tempDir();
    writePolicy(localFolderOf(home, ws.top));
    writePolicy(ws.top);
    expect(baseDir(ws.cwd, undefined, { env: { ...GIT_ENV, ALETHA_HOME: home } })).toBe(ws.top);
  });

  it("stays in the work tree when the repository has no local folder", SLOW, () => {
    const ws = repo();
    expect(baseDir(ws.cwd, undefined, { env: { ...GIT_ENV, ALETHA_HOME: tempDir() } })).toBe(
      ws.top,
    );
  });

  it("is under the working directory outside git, and at a .git folder git does not take", () => {
    const cwd = tempDir();
    expect(baseDir(cwd, undefined, { env: { ...GIT_ENV, ALETHA_HOME: tempDir() } })).toBe(cwd);
    const ws = workspace();
    expect(baseDir(ws.cwd, undefined, { env: { ...GIT_ENV, ALETHA_HOME: tempDir() } })).toBe(
      ws.top,
    );
  });

  it("is refused for a relative ALETHA_HOME in a repository without its own policy", SLOW, () => {
    const ws = repo();
    expect(() =>
      baseDir(ws.cwd, undefined, { env: { ...GIT_ENV, ALETHA_HOME: "relative/home" } }),
    ).toThrow(DriveWebError);
    const refused = drive(ws, ["screenshot"], {
      env: { ...GIT_ENV, ALETHA_HOME: "relative/home" },
    });
    expect(refused).toEqual({
      code: 1,
      out: 'drive web: ALETHA_HOME must be an absolute path, got "relative/home"\n',
    });
  });

  it(
    "is --out as before in local mode: printed relative to the top level, no ALETHA_HOME read",
    SLOW,
    () => {
      const ws = repo();
      const home = tempDir();
      writePolicy(localFolderOf(home, ws.top));
      const shot = drive(ws, ["screenshot", "--out", "shots"], { env: { ALETHA_HOME: home } });
      expect(shot).toEqual({ code: 0, out: "artifact: screenshot app/shots/screenshot-1.png\n" });
      const relative = drive(ws, ["screenshot", "--out", "shots"], {
        env: { ALETHA_HOME: "relative/home" },
      });
      expect(relative).toEqual({
        code: 0,
        out: "artifact: screenshot app/shots/screenshot-2.png\n",
      });
    },
  );

  it("stays at a .git folder git skips for an outer repository in local mode", SLOW, () => {
    const outer = repo();
    const home = tempDir();
    writePolicy(localFolderOf(home, outer.top));
    const inner = join(outer.cwd, "inner");
    mkdirSync(join(inner, ".git"), { recursive: true });
    expect(baseDir(inner, undefined, { env: { ...GIT_ENV, ALETHA_HOME: home } })).toBe(inner);
  });
});
