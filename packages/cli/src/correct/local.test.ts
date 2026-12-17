import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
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

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const POLICY = readFileSync(
  join(REPO_ROOT, "fixtures/policy/cases/valid/tracker-local-without-board.json"),
  "utf8",
);
const QUEUE = ".aletha/corrections.jsonl";
const SOURCE = "https://github.com/acme/widgets/pull/3";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-correct-local-")));
  dirs.push(dir);
  return dir;
}

/**
 * Without inherited `GIT_*` (a calling hook's GIT_DIR would point git at this repo), with a fixed
 * identity, and with `ALETHA_HOME` set by each test to a temp folder, never the caller's.
 */
function envWith(home: string): NodeJS.ProcessEnv {
  return {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
    ALETHA_HOME: home,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "aletha-test",
    GIT_AUTHOR_EMAIL: "aletha-test@example.invalid",
    GIT_COMMITTER_NAME: "aletha-test",
    GIT_COMMITTER_EMAIL: "aletha-test@example.invalid",
  };
}

function git(cwd: string, env: NodeJS.ProcessEnv, ...args: string[]): string {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    env,
  });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
}

/**
 * A repository without Aletha files (one commit on `main`, with a revert `collect` would find)
 * and its local folder under a temp `ALETHA_HOME`, holding a local policy, built by hand where
 * `aletha local path` names it.
 */
function localRepo() {
  const env = envWith(join(temp(), "home"));
  const tree = join(temp(), "app");
  mkdirSync(join(tree, "src"), { recursive: true });
  writeFileSync(join(tree, "src/app.js"), "export {};\n");
  initScratchGit({ cwd: tree, env, quiet: true, branch: "main" });
  git(tree, env, "add", "-A");
  git(tree, env, "commit", "-q", "-m", "base");
  git(tree, env, "commit", "-q", "--allow-empty", "-m", 'Revert "x"');
  const named = runCli(["local", "path"], { cwd: tree, env }).stderr;
  const folder = /no local folder \((.+)\);/.exec(named)?.[1];
  if (folder === undefined) throw new Error(`aletha local path named no folder: ${named}`);
  mkdirSync(join(folder, ".aletha"), { recursive: true });
  writeFileSync(join(folder, ".aletha/policy.json"), POLICY);
  return { tree, folder, env, queue: join(folder, QUEUE) };
}

function aletha(cwd: string, env: NodeJS.ProcessEnv, ...args: string[]) {
  const result = runCli(["correct", ...args], { cwd, env });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

const status = (tree: string, env: NodeJS.ProcessEnv) =>
  git(tree, env, "status", "--porcelain", "--untracked-files=all");

describe("aletha correct in a local folder", () => {
  it(
    "local folder: add appends to its queue, also from a subfolder, and leaves the work tree clean; check and report read it",
    SLOW,
    () => {
      const { tree, env, queue } = localRepo();
      for (const pull of ["3", "6"]) {
        const added = aletha(
          join(tree, "src"),
          env,
          "add",
          "--class",
          "missing-evidence",
          "--source",
          `https://github.com/acme/widgets/pull/${pull}`,
          "--note",
          "Shipped without a proof run.",
        );
        expect(added.code, added.stderr).toBe(0);
        expect(added.stdout.replace(/\(\d{4}-\d{2}-\d{2}\)/, "(<date>)")).toBe(
          `correct add: appended missing-evidence (<date>) to ${queue}\n`,
        );
      }
      expect(readFileSync(queue, "utf8").split("\n")).toHaveLength(3);
      expect(existsSync(join(tree, ".aletha"))).toBe(false);
      expect(status(tree, env)).toBe("");
      expect(aletha(tree, env, "check")).toEqual({
        code: 0,
        stdout: "corrections ok: 2 line(s)\n",
        stderr: "",
      });
      expect(aletha(tree, env, "report")).toEqual({
        code: 0,
        stdout: "missing-evidence 2\n",
        stderr: "",
      });
    },
  );

  it("local folder: check and add name the local folder's queue in their refusals", SLOW, () => {
    const { tree, env, queue } = localRepo();
    expect(aletha(tree, env, "check")).toEqual({
      code: 1,
      stdout: "",
      stderr: `${queue} is missing; create it empty\n`,
    });
    writeFileSync(queue, "not json\n");
    const added = aletha(tree, env, "add", "--class", "a", "--source", "s", "--note", "n");
    expect(added.code).toBe(1);
    const [head, first] = added.stderr.split("\n");
    expect(head).toBe(`correct: ${queue} is invalid; nothing written`);
    expect(first).toContain(`  ${queue}:1: `);
    expect(readFileSync(queue, "utf8")).toBe("not json\n");
    expect(status(tree, env)).toBe("");
  });

  it("local folder: --file keeps its meaning, relative to the working directory", SLOW, () => {
    const { tree, env, queue } = localRepo();
    const added = aletha(
      tree,
      env,
      "add",
      "--class",
      "flaky-test",
      "--source",
      SOURCE,
      "--note",
      "n",
      "--file",
      "mine.jsonl",
    );
    expect(added.code, added.stderr).toBe(0);
    expect(added.stdout).toMatch(/ to mine\.jsonl\n$/);
    expect(existsSync(join(tree, "mine.jsonl"))).toBe(true);
    expect(existsSync(queue)).toBe(false);
  });

  it("local folder: a work tree that holds its own policy keeps its own queue", SLOW, () => {
    const { tree, env, folder } = localRepo();
    mkdirSync(join(tree, ".aletha"));
    writeFileSync(join(tree, ".aletha/policy.json"), POLICY);
    const added = aletha(tree, env, "add", "--class", "a", "--source", SOURCE, "--note", "n");
    expect(added.code, added.stderr).toBe(0);
    expect(added.stdout).toMatch(/ to \.aletha\/corrections\.jsonl\n$/);
    expect(existsSync(join(tree, QUEUE))).toBe(true);
    expect(readdirSync(join(folder, ".aletha"))).toEqual(["policy.json"]);
  });

  it(
    "local folder: a relative ALETHA_HOME is refused by name, with the command's prefix",
    SLOW,
    () => {
      const { tree, env } = localRepo();
      const relative = { ...env, ALETHA_HOME: "relative/home" };
      const refusal = 'ALETHA_HOME must be an absolute path, got "relative/home"\n';
      expect(aletha(tree, relative, "report")).toEqual({
        code: 1,
        stdout: "",
        stderr: `correct: ${refusal}`,
      });
      expect(aletha(tree, relative, "collect", "--since", "2020-01-01")).toEqual({
        code: 1,
        stdout: "",
        stderr: `correct collect: ${refusal}`,
      });
    },
  );
});

describe("aletha correct collect and propose are not part of local mode", () => {
  it(
    "not part of local mode: collect without --file is refused naming --file and writes nothing; with --file it runs",
    SLOW,
    () => {
      const { tree, env, folder } = localRepo();
      expect(aletha(tree, env, "collect", "--since", "2020-01-01")).toEqual({
        code: 1,
        stdout: "",
        stderr: `correct collect: not part of local mode: it reads committed history, and this repository keeps its Aletha files in ${folder}; pass --file <path> for a queue of your choice\n`,
      });
      expect(readdirSync(join(folder, ".aletha"))).toEqual(["policy.json"]);
      const mine = join(temp(), "mine.jsonl");
      const collected = aletha(tree, env, "collect", "--since", "2020-01-01", "--file", mine);
      expect(collected.code, collected.stderr).toBe(0);
      expect(collected.stdout).toMatch(/\(1 revert, /);
      expect(status(tree, env)).toBe("");
    },
  );

  it("not part of local mode: propose without --file is refused naming --file", SLOW, () => {
    const { tree, env, folder } = localRepo();
    const proposal = join(temp(), "proposal.json");
    writeFileSync(
      proposal,
      JSON.stringify({
        schema: 1,
        class: "missing-evidence",
        level: "test",
        sources: [SOURCE, "https://github.com/acme/widgets/pull/6"],
        failsAt: { commit: "a".repeat(40), source: SOURCE },
        check: { command: "node check.mjs", files: ["check.mjs"], setup: null },
        rule: "gate:evidence",
      }),
    );
    expect(aletha(tree, env, "propose", proposal, "--no-run")).toEqual({
      code: 1,
      stdout: "",
      stderr: `correct propose: not part of local mode: it reads a cited commit, and this repository keeps its Aletha files in ${folder}; pass --file <path> for a queue of your choice\n`,
    });
  });
});
