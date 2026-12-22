import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { STOP_HOOK_HARNESSES } from "@aletha/core";
import type { StopHookHarness } from "@aletha/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { initScratchGit, runCli } from "../../testing/index.ts";
import { runInitLocal } from "./run.ts";

// `aletha init --local` wires each harness's user-level hooks file and the pointer skill
// `aletha-local` (#931, docs/architecture/local-mode.md). The user's home folder is a temp folder
// here, and the variables that move a harness's folder are dropped: no test reads the real home.

const REPO_ROOT = resolve(import.meta.dirname, "../../../../..");
const BIN = resolve(import.meta.dirname, "../../bin.ts");
const REFERENCE = join(REPO_ROOT, "fixtures/reference/vite-react");
const RED_GATE = join(REPO_ROOT, "fixtures/hook/repo/red.json");
/** The CLI of this checkout as the written files call it; quoted, so a path with spaces works. */
const CLI = `node ${JSON.stringify(BIN)}`;
const ALL = "claude,cursor,codex,omp";
/** Every test here runs git, some the CLI and the gate, as child processes. */
const SPAWNS = { timeout: 120_000 };

const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), "aletha-init-user-")));
afterAll(() => {
  rmSync(SCRATCH, { recursive: true, force: true });
});

const DROPPED = [
  "ALETHA_HOME",
  "ALETHA_GATE_JUDGE",
  "ALETHA_GATE_ROOT",
  "ALETHA_EVIDENCE_RUN",
  "CLAUDE_CONFIG_DIR",
  "CODEX_HOME",
  "PI_CODING_AGENT_DIR",
  "CURSOR_PROJECT_DIR",
];
const ENV: NodeJS.ProcessEnv = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !key.startsWith("GIT_") && !DROPPED.includes(key),
    ),
  ),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "probe",
  GIT_AUTHOR_EMAIL: "probe@example.invalid",
  GIT_COMMITTER_NAME: "probe",
  GIT_COMMITTER_EMAIL: "probe@example.invalid",
};

function git(dir: string, ...args: string[]): string {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd: dir,
    env: ENV,
    encoding: "utf8",
  });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
}

interface Repo {
  readonly tree: string;
  /** Its local folder under `ALETHA_HOME`. */
  readonly folder: string;
  readonly env: NodeJS.ProcessEnv;
}

/** A user's machine: a home folder and `ALETHA_HOME`, both temp folders. */
interface Machine {
  /** The folder holding the machine's repositories. */
  readonly dir: string;
  readonly user: string;
  readonly aletha: string;
}

function machine(name: string): Machine {
  const dir = join(SCRATCH, name);
  const user = join(dir, "user");
  mkdirSync(user, { recursive: true });
  return { dir, user, aletha: join(dir, "aletha") };
}

/** A git work tree of the vite-react reference fixture without its install, one commit on `main`. */
function repo(at: Machine, name: string): Repo {
  const tree = join(at.dir, name);
  cpSync(REFERENCE, tree, {
    recursive: true,
    filter: (source) => !["node_modules", "dist"].includes(basename(source)),
  });
  initScratchGit({ cwd: tree, env: ENV, quiet: true, branch: "main" });
  git(tree, "add", "-A");
  git(tree, "commit", "-q", "-m", "base");
  const hash = createHash("sha256").update(join(tree, ".git")).digest("hex").slice(0, 8);
  const folder = join(at.aletha, `${name}-${hash}`);
  return { tree, folder, env: { ...ENV, ALETHA_HOME: at.aletha } };
}

function init(at: Machine, { tree, env }: Repo, harness?: string) {
  const options = harness === undefined ? {} : { harness };
  return runInitLocal({ root: tree, cli: CLI, ...options }, { env, home: at.user });
}

/** The user-level paths of each harness in the temp home: hooks file, then skill folder. */
function userPaths(user: string): Record<StopHookHarness, readonly [string, string]> {
  return {
    claude: [join(user, ".claude/settings.json"), join(user, ".claude/skills/aletha-local")],
    cursor: [join(user, ".cursor/hooks.json"), join(user, ".cursor/skills/aletha-local")],
    codex: [join(user, ".codex/hooks.json"), join(user, ".agents/skills/aletha-local")],
    omp: [
      join(user, ".omp/agent/hooks/pre/aletha-local.ts"),
      join(user, ".omp/agent/skills/aletha-local"),
    ],
  };
}

const ORDER: readonly StopHookHarness[] = ["claude", "cursor", "codex", "omp"];

const read = (path: string): unknown => JSON.parse(readFileSync(path, "utf8"));

interface Handler {
  readonly command: string;
  readonly timeout: number;
}

/** The stop command line the harness would run, read back out of its written user-level file. */
function stopCommand(harness: StopHookHarness, file: string): string {
  if (harness === "omp") {
    const literal = /^const STOP_COMMAND = (.+);$/m.exec(readFileSync(file, "utf8"))?.[1];
    if (literal === undefined) throw new Error(`${file}: no STOP_COMMAND`);
    return JSON.parse(literal) as string;
  }
  if (harness === "cursor") {
    const { hooks } = read(file) as { hooks: { stop: readonly Handler[] } };
    return hooks.stop.at(-1)?.command ?? "";
  }
  const { hooks } = read(file) as { hooks: { Stop: readonly { hooks: readonly Handler[] }[] } };
  return hooks.Stop.at(-1)?.hooks[0]?.command ?? "";
}

describe("aletha init --local: the user-level hooks and the pointer skill", SPAWNS, () => {
  it("user-level hooks: each harness's file and skill are created, a second repository keeps them", () => {
    const at = machine("all");
    const first = repo(at, "app");
    const result = init(at, first, ALL);
    expect(result.err).toEqual([]);
    expect(result.code).toBe(0);
    const paths = userPaths(at.user);
    const report = result.out.slice(result.out.indexOf("created: .aletha/corrections.jsonl") + 1);
    expect(report.slice(0, 8)).toEqual(
      ORDER.flatMap((harness) => paths[harness].map((path) => `created: ${path}`)),
    );
    expect(report.slice(8, 13)).toEqual([
      `hooks: claude: stop and edit hook in ${paths.claude[0]}`,
      `hooks: cursor: stop and edit hook in ${paths.cursor[0]}`,
      `hooks: codex: stop and edit hook in ${paths.codex[0]}`,
      `hooks: omp: stop and edit hook in ${paths.omp[0]}`,
      "init: 17 created, 0 updated, 0 kept",
    ]);
    expect(git(first.tree, "status", "--porcelain")).toBe("");

    expect(read(paths.claude[0])).toEqual({
      hooks: {
        Stop: [
          {
            hooks: [
              {
                type: "command",
                command: `${CLI} hook stop --harness claude --local`,
                timeout: 180,
              },
            ],
          },
        ],
        PostToolUse: [
          {
            matcher: "Write|Edit|MultiEdit|NotebookEdit",
            hooks: [
              {
                type: "command",
                command: `${CLI} hook edit --harness claude --local`,
                timeout: 30,
              },
            ],
          },
        ],
      },
    });
    expect(read(paths.cursor[0])).toEqual({
      version: 1,
      hooks: {
        stop: [
          {
            command: `cd "$CURSOR_PROJECT_DIR" && ${CLI} hook stop --harness cursor --local`,
            timeout: 180,
          },
        ],
        postToolUse: [
          {
            command: `cd "$CURSOR_PROJECT_DIR" && ${CLI} hook edit --harness cursor --local`,
            timeout: 30,
            matcher: "Write",
          },
        ],
      },
    });
    const omp = readFileSync(paths.omp[0], "utf8");
    expect(omp).toContain(
      `const EDIT_COMMAND = ${JSON.stringify(`${CLI} hook edit --harness omp --local`)};`,
    );
    expect(omp).not.toContain("START_COMMAND");
    expect(readFileSync(join(paths.codex[1], "SKILL.md"), "utf8")).toContain(`${CLI} local path`);

    const next = result.out.slice(result.out.indexOf("next:") + 1);
    expect(next.some((line) => line.includes("by hand"))).toBe(false);
    expect(next).toContain(
      `   claude: add ${JSON.stringify(at.aletha)} to sandbox.filesystem.allowWrite in ${paths.claude[0]}`,
    );
    expect(next).toContain(
      `   cursor: add ${JSON.stringify(at.aletha)} to additionalReadwritePaths in ${join(at.user, ".cursor/sandbox.json")}`,
    );
    expect(next).toContain(
      `   codex: add ${JSON.stringify(at.aletha)} to sandbox_workspace_write.writable_roots in ${join(at.user, ".codex/config.toml")}`,
    );
    expect(next.some((line) => line.includes("open /hooks in Codex"))).toBe(true);

    const second = repo(at, "other");
    const again = init(at, second, ALL);
    expect(again.code).toBe(0);
    expect(again.out).toContain("init: 9 created, 0 updated, 8 kept");
    expect(again.out).toEqual(
      expect.arrayContaining(
        ORDER.flatMap((harness) => paths[harness].map((path) => `kept: ${path}`)),
      ),
    );
  });

  it("user-level hooks: an existing file keeps its other keys and hooks, an entry without --local stays", () => {
    const at = machine("merge");
    const settings = join(at.user, ".claude/settings.json");
    mkdirSync(join(at.user, ".claude"));
    const project = `${CLI} hook stop --harness claude`;
    const theirs = {
      model: "opus",
      hooks: {
        Stop: [
          {
            hooks: [
              { type: "command", command: "say done" },
              { type: "command", command: project },
            ],
          },
        ],
      },
    };
    writeFileSync(settings, JSON.stringify(theirs));
    const result = init(at, repo(at, "app"), "claude");
    expect(result.code).toBe(0);
    expect(result.out).toContain(`updated: ${settings}`);
    const merged = read(settings) as typeof theirs & {
      hooks: { Stop: unknown[]; PostToolUse: unknown[] };
    };
    expect(merged.model).toBe("opus");
    expect(merged.hooks.Stop).toEqual([
      ...theirs.hooks.Stop,
      { hooks: [{ type: "command", command: `${project} --local`, timeout: 180 }] },
    ]);
    expect(merged.hooks.PostToolUse).toHaveLength(1);
    const written = readFileSync(settings, "utf8");
    expect(init(at, repo(at, "again"), "claude").out).toContain(`kept: ${settings}`);
    expect(readFileSync(settings, "utf8")).toBe(written);
  });

  it("user-level hooks: without --harness, the harnesses whose user-level folder exists", () => {
    const at = machine("default");
    mkdirSync(join(at.user, ".cursor"));
    const result = init(at, repo(at, "app"));
    expect(result.code).toBe(0);
    expect(result.out.filter((line) => line.startsWith("hooks: "))).toEqual([
      `hooks: cursor: stop and edit hook in ${join(at.user, ".cursor/hooks.json")}`,
    ]);
    const next = result.out.slice(result.out.indexOf("next:") + 1);
    expect(next).toContain(`   claude: ${CLI} hook stop --harness claude --local`);
    expect(next).toContain(`   omp: ${CLI} hook edit --harness omp --local`);
    expect(next.some((line) => line.startsWith("   cursor: cd "))).toBe(false);
    expect(existsSync(join(at.user, ".claude"))).toBe(false);
  });

  it("user-level hooks: a run with another CLI line updates the hook entries and the pointer skill", () => {
    const at = machine("moved");
    const app = repo(at, "app");
    expect(init(at, app, "codex").code).toBe(0);
    const [hooks, skill] = userPaths(at.user).codex;
    const moved = runInitLocal(
      { root: app.tree, cli: "aletha", harness: "codex" },
      { env: app.env, home: at.user },
    );
    expect(moved.code).toBe(0);
    expect(moved.out).toEqual(
      expect.arrayContaining([
        `updated: ${hooks}`,
        `updated: ${skill}`,
        "init: 0 created, 2 updated, 9 kept",
      ]),
    );
    expect(stopCommand("codex", hooks)).toBe("aletha hook stop --harness codex --local");
    expect(readFileSync(join(skill, "SKILL.md"), "utf8")).toContain("Run `aletha local path`");
  });

  it("user-level hooks: a relative folder variable stops the run only for a harness being wired, the default included", () => {
    const at = machine("relative");
    const app = repo(at, "app");
    const env = { ...app.env, CODEX_HOME: "rel/codex" };
    const run = (harness?: string) =>
      runInitLocal(
        { root: app.tree, cli: CLI, ...(harness === undefined ? {} : { harness }) },
        { env, home: at.user },
      );
    const refusal = [
      'init: CODEX_HOME must be an absolute path, got "rel/codex"',
      "init: nothing was written",
    ];
    expect(run("claude,codex").err).toEqual(refusal);
    // Without --harness the relative variable counts as a detected harness, whatever the cwd.
    expect(run().err).toEqual(refusal);
    expect(existsSync(at.aletha)).toBe(false);
    expect(run("claude").code).toBe(0);
  });

  it("aletha-local: the pointer skill passes the skills lint", () => {
    const at = machine("lint");
    expect(init(at, repo(at, "app"), "claude,omp").code).toBe(0);
    for (const dir of [".claude/skills", ".omp/agent/skills"]) {
      const lint = runCli(["skills", "lint", dir, "--root", at.user], { cwd: at.user, env: ENV });
      expect([lint.status, lint.output]).toEqual([0, "skills ok: 1 skill(s)\n"]);
    }
  });
});

describe("aletha init --local: a refused user-level path, and nothing is written", SPAWNS, () => {
  /**
   * Runs `init --local` for `harness` and asserts the refusal `line` first and that nothing was
   * written: no `ALETHA_HOME`, no other harness's file, the repository untouched.
   */
  function refused(at: Machine, harness: string, line: string): void {
    const app = repo(at, "app");
    const result = init(at, app, harness);
    expect(result.code).toBe(1);
    expect([result.err[0], result.err.at(-1)]).toEqual([line, "init: nothing was written"]);
    expect(existsSync(at.aletha)).toBe(false);
    expect(existsSync(join(at.user, ".claude/settings.json"))).toBe(false);
    expect(git(app.tree, "status", "--porcelain")).toBe("");
  }

  it("a user-level hooks file that is no JSON object: nothing is written, the local folder included", () => {
    const at = machine("array");
    mkdirSync(join(at.user, ".codex"));
    const file = join(at.user, ".codex/hooks.json");
    writeFileSync(file, "[]\n");
    refused(
      at,
      "claude,codex",
      `init: ${file}: holds an array, not a JSON object; make it an object such as {} or delete it, then run again`,
    );
    expect(readFileSync(file, "utf8")).toBe("[]\n");
  });

  it("a symlink on the way: nothing is written", () => {
    const at = machine("link");
    mkdirSync(join(at.user, "dotfiles"));
    symlinkSync(join(at.user, "dotfiles"), join(at.user, ".claude"));
    refused(
      at,
      "claude",
      `init: ${join(at.user, ".claude/settings.json")}: .claude is a symlink: init writes only below real folders of the root, so nothing lands outside it; put the folder itself there`,
    );
  });

  it("a file where the skill's folder is needed: nothing is written", () => {
    const at = machine("file");
    const skill = join(at.user, ".cursor/skills/aletha-local");
    mkdirSync(join(at.user, ".cursor/skills"), { recursive: true });
    writeFileSync(skill, "");
    refused(
      at,
      "claude,cursor",
      `init: ${skill}: is a file where the skill's folder is needed: move it away`,
    );
  });
});

/** A fresh stop, as each harness's stop codec reads it. */
const FRESH = '{"stop_hook_active":false,"loop_count":0}';
const ALLOW: Readonly<Record<StopHookHarness, string>> = {
  claude: "",
  omp: '{"block":false}\n',
  cursor: "{}\n",
  codex: "{}\n",
};

describe("aletha init --local: the written user-level hook runs the real stop hook", SPAWNS, () => {
  const at = machine("run");
  let wired: Repo;
  let bare: Repo;
  beforeAll(() => {
    wired = repo(at, "app");
    bare = repo(at, "bare");
    expect(init(at, wired, ALL).code).toBe(0);
    cpSync(RED_GATE, join(wired.folder, ".aletha/gate.json"));
    const { branchPrefix } = read(join(wired.folder, ".aletha/policy.json")) as {
      branchPrefix: string;
    };
    for (const tree of [wired.tree, bare.tree]) {
      git(tree, "switch", "-q", "-c", `${branchPrefix}7-probe`);
    }
  }, SPAWNS.timeout);

  /** Runs `command` through the shell as the harness does: Cursor from its own folder. */
  function runHook(harness: StopHookHarness, command: string, tree: string) {
    const cwd = harness === "cursor" ? join(at.user, ".cursor") : tree;
    const env = { ...wired.env, CURSOR_PROJECT_DIR: tree };
    return spawnSync(command, { shell: true, cwd, input: FRESH, encoding: "utf8", env });
  }

  it.each(STOP_HOOK_HARNESSES)(
    "%s: the user-level hook blocks a red task branch of a repository with a local folder and is silent in one without",
    (harness) => {
      const command = stopCommand(harness, userPaths(at.user)[harness][0]);
      expect(command.endsWith(`${CLI} hook stop --harness ${harness} --local`)).toBe(true);
      const blocked = runHook(harness, command, wired.tree);
      expect(blocked.status).toBe(0);
      expect(blocked.stdout).toContain("always-red");
      expect(blocked.stdout).not.toBe(ALLOW[harness]);
      const silent = runHook(harness, command, bare.tree);
      expect([silent.status, silent.stdout, silent.stderr]).toEqual([0, ALLOW[harness], ""]);
      expect(git(wired.tree, "status", "--porcelain")).toBe("");
    },
  );
});
