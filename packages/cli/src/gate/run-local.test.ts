import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { initScratchGit, runCli } from "../testing/index.ts";
import { GateRefusal, runGate } from "./index.ts";
import type { GateRunOptions } from "./run.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const BIN = resolve(import.meta.dirname, "../bin.ts");
const FEATURE_REPO = join(REPO_ROOT, "fixtures/feature-map/repo");
const LOCAL_POLICY = join(
  REPO_ROOT,
  "fixtures/policy/cases/valid/tracker-local-without-board.json",
);
const SKILL =
  "---\nname: verify-demo\ndescription: Drives the demo. Use when verifying it.\n---\n\n# Demo\n";

const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), "aletha-gate-local-")));
afterAll(() => {
  rmSync(SCRATCH, { recursive: true, force: true });
});

/**
 * The environment without inherited `GIT_*` variables, user git config, an `ALETHA_HOME` or a
 * gate's judge, with a fixed identity.
 */
const DROPPED = ["ALETHA_HOME", "ALETHA_GATE_JUDGE", "ALETHA_GATE_ROOT", "ALETHA_EVIDENCE_RUN"];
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
  NO_COLOR: "1",
  FORCE_COLOR: "0",
};

/** Every test here runs git, most also the CLI, as child processes. */
const SPAWNS = { timeout: 60_000 };

function git(dir: string, ...args: string[]): string {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd: dir,
    env: ENV,
    encoding: "utf8",
  });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
}

interface LocalRepo {
  /** The work tree's top level: `src/` of `fixtures/feature-map/repo`, no Aletha file. */
  readonly tree: string;
  /** Its local folder, made by hand: policy, gate config, empty queue, the skill `verify-demo`. */
  readonly folder: string;
  readonly env: NodeJS.ProcessEnv;
}

/**
 * A git work tree `app` without Aletha files, committed on `main`, on branch `feature`, and its
 * local folder under a temp `ALETHA_HOME` (no `init --local` yet) holding a local policy with
 * `base: refs/heads/main`, a gate config with `checks`, an empty correction queue and the skill
 * `verify-demo` with its feature map, so the local folder is the state root.
 */
function localRepo(name: string, checks: object[]): LocalRepo {
  const tree = join(SCRATCH, name, "app");
  cpSync(join(FEATURE_REPO, "src"), join(tree, "src"), { recursive: true });
  initScratchGit({ cwd: tree, env: ENV, quiet: true, branch: "main" });
  git(tree, "add", "-A");
  git(tree, "commit", "-q", "-m", "base");
  git(tree, "switch", "-q", "-c", "feature");
  const home = join(SCRATCH, name, "home");
  const hash = createHash("sha256").update(join(tree, ".git")).digest("hex").slice(0, 8);
  const folder = join(home, `app-${hash}`);
  mkdirSync(join(folder, ".aletha"), { recursive: true });
  cpSync(LOCAL_POLICY, join(folder, ".aletha/policy.json"));
  writeFileSync(join(folder, ".aletha/gate.json"), JSON.stringify({ schema: 1, checks }));
  writeFileSync(join(folder, ".aletha/corrections.jsonl"), "");
  const skill = join(folder, ".agents/skills/verify-demo");
  cpSync(join(FEATURE_REPO, ".agents/skills/verify-demo"), skill, { recursive: true });
  writeFileSync(join(skill, "SKILL.md"), SKILL);
  return { tree, folder, env: { ...ENV, ALETHA_HOME: home } };
}

/** A check that prints its working directory and both gate variables, then fails to show them. */
const WHERE = {
  id: "where",
  run: 'printf "%s|%s|%s\\n" "$PWD" "$ALETHA_GATE_JUDGE" "$ALETHA_GATE_ROOT"; exit 1',
};

function gate(cwd: string, env: NodeJS.ProcessEnv, options: GateRunOptions = {}) {
  return runGate(undefined, { cwd, env, cliEntry: BIN, ...options });
}

async function refusalOf(run: Promise<unknown>): Promise<string> {
  try {
    await run;
  } catch (error) {
    if (error instanceof GateRefusal) return error.message;
    throw error;
  }
  throw new Error("expected runGate to refuse");
}

/** Runs `aletha <args>` from sources in `cwd`: exit code and stdout and stderr in order. */
function aletha(cwd: string, env: NodeJS.ProcessEnv, ...args: string[]) {
  const result = runCli(args, { cwd, env });
  return { code: result.status, out: result.output };
}

describe("gate run with the gate config of the local folder", SPAWNS, () => {
  it("local folder: from a subfolder, its rows run in the work tree's top level with both variables set", async () => {
    const { tree, folder, env } = localRepo("where", [WHERE]);
    const { report, red } = await gate(join(tree, "src/greet"), env);
    expect(red).toEqual(["where"]);
    expect(report).toContain(`\n${tree}|${folder}|${tree}\n`);
    const cli = aletha(join(tree, "src"), env, "gate", "run");
    expect(cli.code).toBe(1);
    expect(cli.out).toContain(`\n${tree}|${folder}|${tree}\n`);
    expect(git(tree, "status", "--porcelain")).toBe("");
  });

  it("local folder: --fix runs the autofix in the work tree; with an explicit --root it is refused", async () => {
    const fixable = { id: "fixed", run: "test -f fixed", autofix: "touch fixed" };
    const { tree, env } = localRepo("fix", [fixable]);
    expect(await gate(tree, env, { fix: true })).toMatchObject({ green: true, fixes: 1 });
    expect(existsSync(join(tree, "fixed"))).toBe(true);
    const refused = aletha(tree, env, "gate", "run", "--fix", "--root", ".");
    expect(refused).toEqual({
      code: 1,
      out: "gate: --fix writes the tree it judges; run it without --root\n",
    });
  });

  it("local folder: --changed lists the work tree's changes against the local policy's base", async () => {
    const changed = {
      id: "changed",
      run: "exit 1",
      files: ["src/**"],
      changed: "echo {files}; exit 1",
    };
    const { tree, env } = localRepo("changed", [changed]);
    appendFileSync(join(tree, "src/greet/index.js"), "// changed\n");
    git(tree, "commit", "-q", "-am", "change");
    const { report } = await gate(tree, env, { changed: true });
    expect(report).toContain("\nsrc/greet/index.js\n");
  });

  it("local folder: with --config or --root, or a policy in the work tree, the caller judges as before", async () => {
    const { tree, env } = localRepo("caller", [WHERE]);
    expect(await refusalOf(gate(tree, env, { root: "." }))).toBe(
      "gate: no config at .aletha/gate.json; create it or pass --config",
    );
    expect(await refusalOf(runGate(".aletha/gate.json", { cwd: tree, env }))).toBe(
      "gate: no config at .aletha/gate.json; create it or pass --config",
    );
    mkdirSync(join(tree, ".aletha"));
    cpSync(LOCAL_POLICY, join(tree, ".aletha/policy.json"));
    writeFileSync(join(tree, ".aletha/gate.json"), JSON.stringify({ schema: 1, checks: [WHERE] }));
    expect((await gate(tree, env)).report).toContain(`\n${tree}|${tree}|${tree}\n`);
    expect(await refusalOf(gate(join(tree, "src"), env))).toBe(
      "gate: no config at .aletha/gate.json; create it or pass --config",
    );
  });

  it("local folder: --results naming its gate config is refused and the config kept, also with a bad flag", () => {
    const { tree, folder, env } = localRepo("results", [WHERE]);
    const config = join(folder, ".aletha/gate.json");
    for (const extra of [[], ["--phase", "nope"]]) {
      expect(aletha(tree, env, "gate", "run", "--results", config, ...extra)).toEqual({
        code: 1,
        out: `gate: --results ${config}: is the gate config; name another file\n`,
      });
      expect(existsSync(config)).toBe(true);
    }
  });

  it("local folder: a relative ALETHA_HOME is refused", async () => {
    const { tree, env } = localRepo("relative", [WHERE]);
    expect(await refusalOf(gate(tree, { ...env, ALETHA_HOME: "relative/home" }))).toBe(
      'gate: ALETHA_HOME must be an absolute path, got "relative/home"',
    );
  });
});

const BUILTINS = [
  { id: "corrections", use: "aletha/corrections" },
  { id: "skills", use: "aletha/skills" },
  { id: "feature-map", use: "aletha/map-lint" },
];

describe("built-ins in local mode read the state root", SPAWNS, () => {
  it("state root: corrections, skills and map-lint are green on the local folder's files", () => {
    const { tree, env } = localRepo("builtins-green", BUILTINS);
    expect(aletha(join(tree, "src"), env, "gate", "run")).toEqual({
      code: 0,
      out: "✔ corrections\n✔ skills\n✔ feature-map\n\ngate: GREEN\n",
    });
    expect(git(tree, "status", "--porcelain")).toBe("");
  });

  it("state root: a bad line in the local folder's queue turns corrections red, naming that file", () => {
    const { tree, folder, env } = localRepo("builtins-red", BUILTINS);
    appendFileSync(join(folder, ".aletha/corrections.jsonl"), "not json\n");
    const run = aletha(tree, env, "gate", "run");
    expect(run.code).toBe(1);
    expect(run.out).toMatch(/^✖ corrections\n✔ skills\n✔ feature-map\n/);
    expect(run.out).toContain(`${folder}/.aletha/corrections.jsonl:1: `);
    expect(run.out).toMatch(/\ngate: RED \(corrections\)\n$/);
  });

  it("state root: a map-drift row is red with the reason local mode has no drift check", () => {
    const { tree, env } = localRepo("builtins-drift", [
      { id: "map-drift", use: "aletha/map-drift" },
    ]);
    const run = aletha(tree, env, "gate", "run");
    expect(run.code).toBe(1);
    expect(run.out).toContain("local mode has no drift check");
  });
});
