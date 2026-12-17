import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { initScratchGit, runCli } from "../testing/index.ts";
import { readBundle } from "./bundle.ts";

// Local mode (docs/architecture/local-mode.md): a work tree without Aletha files whose state root
// is its local folder. Bundle, transcripts, lock and page lie there; the proofs run in the work
// tree, and its change key is measured there.

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const DIR = ".aletha/evidence/1/";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);

// Inherited GIT_* variables would point git at this repo, GITHUB_HEAD_REF names this ticket's
// branch inside GitHub Actions, and an inherited ALETHA_* variable (a proof run's marker, the
// gate's judge, a home) would change what the commands read.
const ENV: NodeJS.ProcessEnv = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        !key.startsWith("GIT_") &&
        !key.startsWith("ALETHA_") &&
        key !== "GITHUB_HEAD_REF" &&
        key !== "GITHUB_ACTIONS",
    ),
  ),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "aletha-test",
  GIT_AUTHOR_EMAIL: "aletha-test@example.invalid",
  GIT_COMMITTER_NAME: "aletha-test",
  GIT_COMMITTER_EMAIL: "aletha-test@example.invalid",
};

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "aletha-evidence-local-"));
  dirs.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", env: ENV });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
}

/** Writes `content` to `path` under `root`, creating its folders. */
function put(root: string, path: string, content: string | Buffer): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

/**
 * A work tree without Aletha files and without a remote, with `src/app.js` and `media/shot.png`
 * committed on `trunk`, then `agent/1-probe` checked out; and its local folder under a temp
 * `ALETHA_HOME`, made by hand: this repo's policy with `branchPrefix: "agent/"` and
 * `base: refs/heads/trunk`. `env` sets that home.
 */
function localRepo(): { tree: string; folder: string; env: NodeJS.ProcessEnv } {
  const tree = join(tempDir(), "app");
  put(tree, "src/app.js", "export const answer = 42;\n");
  put(tree, "media/shot.png", PNG);
  initScratchGit({ cwd: tree, env: ENV, quiet: true, branch: "trunk" });
  git(tree, "add", "-A");
  git(tree, "commit", "-q", "-m", "base");
  git(tree, "switch", "-q", "-c", "agent/1-probe");
  const home = join(tempDir(), "home");
  const key = createHash("sha256")
    .update(realpathSync(join(tree, ".git")))
    .digest("hex");
  const folder = join(home, `app-${key.slice(0, 8)}`);
  const policy = JSON.parse(readFileSync(join(REPO_ROOT, ".aletha/policy.json"), "utf8")) as object;
  put(
    folder,
    ".aletha/policy.json",
    JSON.stringify({ ...policy, branchPrefix: "agent/", base: "refs/heads/trunk" }),
  );
  return { tree, folder, env: { ...ENV, ALETHA_HOME: home } };
}

function evidence(cwd: string, args: string[], env: NodeJS.ProcessEnv) {
  const result = runCli(["evidence", ...args], { cwd, env });
  return { code: result.status, out: result.stdout + result.stderr };
}

const status = (tree: string) => git(tree, "status", "--porcelain", "--untracked-files=all");

describe("aletha evidence in the local folder", () => {
  it("local folder: a recorded proof lands there, ran in the work tree, which stays clean", () => {
    const { tree, folder, env } = localRepo();
    const args = [
      "run",
      "P1",
      "reads the app",
      "--expect-output",
      "answer",
      "--",
      "cat src/app.js",
    ];
    expect(evidence(join(tree, "src"), args, env)).toEqual({
      code: 0,
      out: `✔ P1 exit 0, output matches /answer/ → ${join(folder, DIR, "P1.txt")}\n`,
    });
    expect(readFileSync(join(folder, DIR, "P1.txt"), "utf8")).toBe("export const answer = 42;\n");
    expect(readBundle(folder, 1)?.runs[0]?.transcript).toBe(`${DIR}P1.txt`);
    expect(existsSync(join(tree, ".aletha"))).toBe(false);
    expect(status(tree)).toBe("");
  });

  it("local folder: rerun, rerun --check and summary read the bundle there", () => {
    const { tree, folder, env } = localRepo();
    expect(evidence(tree, ["run", "P1", "true succeeds", "--", "true"], env).code).toBe(0);
    const transcript = join(folder, DIR, "P1.txt");
    expect(evidence(tree, ["rerun"], env)).toEqual({
      code: 0,
      out: `✔ P1 exit 0 → ${transcript} (transcript kept)\n`,
    });
    expect(evidence(tree, ["rerun", "--check"], env)).toEqual({
      code: 0,
      out: `✔ P1 exit 0 → ${transcript}\nevidence: 1 proofs pass, 0 fail\n`,
    });
    expect(evidence(tree, ["summary"], env).out).toContain("| P1 | true succeeds |");
    writeFileSync(join(tree, "src/app.js"), "export const answer = 43;\n");
    expect(evidence(tree, ["rerun"], env)).toEqual({
      code: 0,
      out: `✔ P1 exit 0 → ${transcript} (transcript rewritten: the branch's change differs)\n`,
    });
    expect(status(tree)).toBe(" M src/app.js\n");
  });

  it("local folder: a stale lock and an unknown run are refused, naming the files there", () => {
    const { tree, folder, env } = localRepo();
    const lock = join(folder, ".aletha/.cache/evidence/1/lock");
    put(folder, ".aletha/.cache/evidence/1/lock", "not a pid\n");
    const locked = evidence(tree, ["run", "P1", "true succeeds", "--", "true"], env);
    expect(locked.code).toBe(1);
    expect(locked.out).toContain(`${lock} names no pid`);
    expect(locked.out).toContain(`rm ${lock}`);
    rmSync(lock);
    expect(evidence(tree, ["run", "P1", "true succeeds", "--", "true"], env).code).toBe(0);
    const unknown = evidence(tree, ["artifacts", "P2"], env);
    expect(unknown.code).toBe(1);
    expect(unknown.out).toContain(`no run P2 in ${join(folder, DIR, "evidence.json")}`);
    const none = evidence(tree, ["artifacts", "P1"], env);
    expect(none.code).toBe(1);
    expect(none.out).toContain(`P1's transcript ${join(folder, DIR, "P1.txt")} names no artifact`);
  });

  it("local folder: without a bundle, summary names the record there", () => {
    const { tree, folder, env } = localRepo();
    expect(evidence(tree, ["summary"], env)).toEqual({
      code: 1,
      out: `evidence summary: no evidence in ${join(folder, DIR, "evidence.json")}; capture it: aletha evidence run P1 "<claim>" -- <command>\n`,
    });
  });

  it("local folder: artifacts under .aletha/ are the local folder's, others the work tree's; the page lies there", () => {
    const { tree, folder, env } = localRepo();
    put(folder, ".aletha/.cache/drive/s1/home.png", PNG);
    const printed =
      "printf 'artifact: screenshot %s\\n' .aletha/.cache/drive/s1/home.png media/shot.png";
    expect(evidence(tree, ["run", "P1", "shows the app", "--", printed], env).code).toBe(0);
    expect(evidence(tree, ["artifacts", "P1"], env)).toEqual({
      code: 0,
      out: "artifact: P1 screenshot .aletha/.cache/drive/s1/home.png\nartifact: P1 screenshot media/shot.png\n",
    });
    const page = join(folder, ".aletha/.cache/evidence/1/evidence-1.html");
    expect(evidence(tree, ["page"], env)).toEqual({ code: 0, out: `page: ${page}\n` });
    expect(readFileSync(page, "utf8").split("<img").length - 1).toBe(2);
    expect(status(tree)).toBe("");
  });

  it("local folder: an .aletha/ artifact that exists only in the work tree is refused as missing", () => {
    const { tree, env } = localRepo();
    put(tree, ".aletha/.cache/drive/s1/home.png", PNG);
    const printed = "echo 'artifact: screenshot .aletha/.cache/drive/s1/home.png'";
    expect(evidence(tree, ["run", "P1", "shows the app", "--", printed], env).code).toBe(0);
    const refused = evidence(tree, ["artifacts", "P1"], env);
    expect(refused.code).toBe(1);
    expect(refused.out).toContain(
      "screenshot .aletha/.cache/drive/s1/home.png, which does not exist",
    );
  });
});
