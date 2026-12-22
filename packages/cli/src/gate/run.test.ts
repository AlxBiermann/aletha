import { spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  constants,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { initScratchGit, runCli } from "../testing/index.ts";
import { GateRefusal, runGate } from "./index.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const BIN = resolve(import.meta.dirname, "../bin.ts");

const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), "aletha-gate-run-")));
afterAll(() => {
  rmSync(SCRATCH, { recursive: true, force: true });
});

/** The environment without inherited `GIT_*` variables or user git config, with a fixed identity. */
const ENV: NodeJS.ProcessEnv = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "probe",
  GIT_AUTHOR_EMAIL: "probe@example.invalid",
  GIT_COMMITTER_NAME: "probe",
  GIT_COMMITTER_EMAIL: "probe@example.invalid",
};

const BUDGET_FIX =
  'fix: make the check faster, narrow it with "files" and "changed", or raise "budgetSeconds" (or pass --budget <s>)';

/** Runs `aletha gate run <args>` in `cwd` (default: the repo root). */
function gateRun(args: string[], cwd = REPO_ROOT) {
  const result = runCli(["gate", "run", ...args], { cwd, env: ENV });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** Writes a gate config with `checks` (and `extra` root keys) to a scratch file; returns its path. */
function config(name: string, checks: unknown[], extra: object = {}): string {
  const file = join(SCRATCH, `${name}.json`);
  writeFileSync(file, JSON.stringify({ schema: 1, ...extra, checks }));
  return file;
}

/** A check running `node -e <script>`. */
function nodeCheck(id: string, script: string, fix?: string) {
  return { id, run: `node -e ${JSON.stringify(script)}`, ...(fix === undefined ? {} : { fix }) };
}

async function refusalOf(
  configPath: string,
  options: Parameters<typeof runGate>[1] = {},
): Promise<string> {
  try {
    await runGate(configPath, options);
  } catch (error) {
    if (error instanceof GateRefusal) return error.message;
    throw error;
  }
  throw new Error("expected runGate to refuse");
}

function git(dir: string, ...args: string[]): string {
  const result = spawnSync("git", args, { cwd: dir, env: ENV, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

/** Writes `files` (path → content) under `dir`, creating directories. */
function writeFiles(dir: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(resolve(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
}

/** Branch `feature` off a commit of `files` or a fixture directory; only `main` has a remote ref. */
function makeRepo(name: string, files: Record<string, string> | string, branch = "main"): string {
  const dir = join(SCRATCH, name);
  mkdirSync(dir);
  if (typeof files === "string") cpSync(files, dir, { recursive: true });
  else writeFiles(dir, files);
  initScratchGit({ cwd: dir, env: ENV, quiet: true, branch });
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  if (branch === "main") git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(dir, "switch", "-q", "-c", "feature");
  return dir;
}

it("gate scratch repo keeps its base and starts clean with automatic maintenance off", () => {
  const dir = makeRepo("clean-branch", { "a.md": "a\n" });
  expect(git(dir, "config", "--local", "--get", "gc.auto")).toBe("0");
  expect(git(dir, "config", "--local", "--get", "maintenance.auto")).toBe("false");
  expect(git(dir, "branch", "--show-current")).toBe("feature");
  expect(git(dir, "status", "--porcelain")).toBe("");
  const base = git(dir, "rev-parse", "main");
  expect(git(dir, "rev-parse", "HEAD")).toBe(base);
  expect(git(dir, "rev-parse", "refs/remotes/origin/main")).toBe(base);
});

/** PIDs a test waits on with `gone`; what a failed test leaves running is killed after the file. */
const awaited = new Set<number>();
afterAll(() => {
  for (const pid of awaited) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // gone meanwhile
    }
  }
});

/** FIFOs made by `fifo`; a reader still waiting for a writer after its test is released. */
const fifos: string[] = [];
afterEach(() => {
  for (const path of fifos.splice(0)) {
    try {
      closeSync(openSync(path, constants.O_WRONLY | constants.O_NONBLOCK));
    } catch {
      // no reader waiting (ENXIO)
    }
  }
});

/** SIGKILLs the process whose PID a check wrote to `file`, if it wrote one. */
function killFrom(file: string): void {
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  if (/^\d+\n$/.test(text)) process.kill(Number(text), "SIGKILL");
}

/**
 * Makes a FIFO at `path` and reads it: resolves with what was written once every process that
 * opened it for writing has closed it, which a process does at its end, killed or not. Call it
 * before the check runs: a check's open of the FIFO waits for this reader. No limit of its own:
 * vitest's `testTimeout` (`vitest.config.ts`) fails a test whose writer stays, so a process waited
 * on must outlive that (`sleep 300`).
 */
function fifo(path: string): Promise<string> {
  const made = spawnSync("mkfifo", [path], { encoding: "utf8" });
  if (made.status !== 0) throw new Error(`mkfifo ${path}: ${made.stderr}`);
  fifos.push(path);
  return readFile(path, "utf8");
}

/**
 * Resolves once process `pid` has ended: `held` is the `fifo` whose write end the check opened
 * before it started the process (`exec 3>x.fifo`), so the process holds it until it ends. The
 * kernel closes it as the process exits; no event of this process tree announces that otherwise.
 */
async function gone(pid: number, held: Promise<string>): Promise<void> {
  awaited.add(pid);
  await held;
  awaited.delete(pid);
}

describe("aletha gate run", () => {
  it("prints the green report and exits 0", () => {
    expect(gateRun(["--config", "fixtures/gate/green.json"])).toEqual({
      code: 0,
      stdout: "✔ always-green\n\ngate: GREEN\n",
      stderr: "",
    });
  });

  it("prints a red check's output and fix in Stage 0's layout and exits 1", () => {
    expect(gateRun(["--config", "fixtures/gate/red.json"])).toEqual({
      code: 1,
      stdout: [
        "✔ always-green",
        "✖ always-red",
        "",
        "✖ always-red",
        "red on purpose",
        "fix: make it green",
        "",
        "gate: RED (always-red)",
        "",
      ].join("\n"),
      stderr: "",
    });
  });

  it("durations: --durations ends each check's line with its seconds and changes nothing else", () => {
    const plain = gateRun(["--config", "fixtures/gate/red.json"]);
    const timed = gateRun(["--config", "fixtures/gate/red.json", "--durations"]);
    expect(timed.code).toBe(1);
    expect(timed.stderr).toBe("");
    expect(timed.stdout).toMatch(/^✔ always-green \(\d+\.\d s\)\n✖ always-red \(\d+\.\d s\)\n\n/);
    // Without the seconds the report is the one without the flag, last line included.
    expect(timed.stdout.replace(/ \(\d+\.\d s\)$/gm, "")).toBe(plain.stdout);
    expect(timed.stdout).toMatch(/\ngate: RED \(always-red\)\n$/);
  });

  it("refuses an invalid config on stderr, naming each key path", () => {
    const result = gateRun(["--config", "fixtures/gate/invalid.json"]);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toMatch(
      /^gate config invalid: fixtures\/gate\/invalid\.json\n {2}checks\.1\.run: /,
    );
  });

  it("reads .aletha/gate.json in the working directory by default", () => {
    const dir = join(SCRATCH, "default");
    mkdirSync(join(dir, ".aletha"), { recursive: true });
    writeFileSync(
      join(dir, ".aletha/gate.json"),
      JSON.stringify({ schema: 1, checks: [nodeCheck("cwd", "process.exit(0)")] }),
    );
    expect(gateRun([], dir)).toEqual({ code: 0, stdout: "✔ cwd\n\ngate: GREEN\n", stderr: "" });
  });

  it("refuses a missing config file", () => {
    expect(gateRun([], SCRATCH)).toEqual({
      code: 1,
      stdout: "",
      stderr: "gate: no config at .aletha/gate.json; create it or pass --config\n",
    });
    expect(gateRun(["--config", "nope.json"], SCRATCH).stderr).toBe(
      "gate: no config at nope.json; create it or pass --config\n",
    );
  });

  it("refuses a config that is not JSON", () => {
    const file = join(SCRATCH, "broken.json");
    writeFileSync(file, "{ schema: 1");
    const result = gateRun(["--config", "broken.json"], SCRATCH);
    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/^gate config invalid: broken\.json\n {2}\S/);
  });

  it("runs only the --only checks, in file order, and refuses unknown or empty lists", () => {
    const red = "fixtures/gate/red.json";
    expect(gateRun(["--config", red, "--only", "always-green"]).stdout).toBe(
      "✔ always-green\n\ngate: GREEN\n",
    );
    expect(gateRun(["--config", red, "--only", " always-red , always-green "]).stdout).toMatch(
      /^✔ always-green\n✖ always-red\n/,
    );
    const valid = "valid: always-green, always-red\n";
    expect(gateRun(["--config", red, "--only", "nope,always-red,other"])).toEqual({
      code: 1,
      stdout: "",
      stderr: `unknown check id(s): nope, other; ${valid}`,
    });
    expect(gateRun(["--config", red, "--only", ","]).stderr).toBe(
      `unknown check id(s): (none given); ${valid}`,
    );
  });

  it("runs only the checks of --phase, in file order; without it every check", () => {
    const phases = "fixtures/gate/phases.json";
    expect(gateRun(["--config", phases, "--phase", "static"])).toEqual({
      code: 0,
      stdout: "✔ reads\n\ngate: GREEN\n",
      stderr: "",
    });
    expect(gateRun(["--config", phases, "--phase", "exec"]).stdout).toBe(
      "✔ executes\n✔ undeclared\n\ngate: GREEN\n",
    );
    expect(gateRun(["--config", phases]).stdout).toBe(
      "✔ reads\n✔ executes\n✔ undeclared\n\ngate: GREEN\n",
    );
    expect(gateRun(["--config", phases, "--phase", "exec", "--only", "undeclared,reads"])).toEqual({
      code: 0,
      stdout: "✔ undeclared\n\ngate: GREEN\n",
      stderr: "",
    });
  });

  it("refuses an unknown phase and a phase that selects no check", () => {
    const phases = "fixtures/gate/phases.json";
    expect(gateRun(["--config", phases, "--phase", "later"])).toEqual({
      code: 1,
      stdout: "",
      stderr: 'unknown phase "later"; valid: static, exec\n',
    });
    expect(gateRun(["--config", phases, "--phase=", "--only", "reads"]).stderr).toBe(
      'unknown phase ""; valid: static, exec\n',
    );
    const only = ["--config", phases, "--phase", "static", "--only", "undeclared,executes"];
    expect(gateRun(only)).toEqual({
      code: 1,
      stdout: "",
      stderr:
        "--phase static with --only selects no check (undeclared is exec, executes is exec)\n",
    });
    expect(gateRun(["--config", phases, "--phase", "exec", "--only", "reads,reads"]).stderr).toBe(
      "--phase exec with --only selects no check (reads is static, reads is static)\n",
    );
    const builtinOnly = config("phase-builtin", [
      { id: "feature-map", use: "aletha/map-lint" },
      { id: "map-drift", use: "aletha/map-drift" },
    ]);
    expect(gateRun(["--config", builtinOnly, "--phase", "exec"], SCRATCH)).toEqual({
      code: 1,
      stdout: "",
      stderr: "--phase exec selects no check (feature-map is static, map-drift is static)\n",
    });
  });
});

describe("runGate", () => {
  it("runs every check after a red one, through sh in the cwd with colour off", async () => {
    const file = config("env", [
      nodeCheck("first-red", "process.exit(3)"),
      { id: "shell", run: "test -n \"$0\" && printf 'sh ok'; exit 1" },
      nodeCheck(
        "env",
        "console.log(process.env.NO_COLOR + process.env.FORCE_COLOR, process.cwd()); process.exit(1)",
      ),
      nodeCheck("last-green", "process.exit(0)"),
    ]);
    const { report, green } = await runGate(file, {
      cwd: SCRATCH,
      env: { ...process.env, NO_COLOR: "", FORCE_COLOR: "3" },
    });
    expect(green).toBe(false);
    expect(report).toBe(
      [
        "✖ first-red",
        "✖ shell",
        "✖ env",
        "✔ last-green",
        "",
        "✖ first-red",
        "(no output)",
        "",
        "✖ shell",
        "sh ok",
        "",
        "✖ env",
        `10 ${SCRATCH}`,
        "",
        "gate: RED (first-red, shell, env)",
      ].join("\n"),
    );
  });

  it("interleaves stderr, strips ANSI codes and normalises CRLF", async () => {
    const script =
      "process.stdout.write('\\u001b[31mone\\u001b[0m\\r\\n'); console.error('two'); process.stdout.write('three\\r\\n'); process.exit(1)";
    const { report } = await runGate(config("ansi", [nodeCheck("ansi", script, "fix it")]), {
      cwd: SCRATCH,
    });
    expect(report).toBe("✖ ansi\n\n✖ ansi\none\ntwo\nthree\nfix: fix it\n\ngate: RED (ansi)");
  });

  it("caps a red check's output at 40 lines", async () => {
    const script = "for (let i = 1; i <= 45; i++) console.log('line ' + i); process.exit(1)";
    const { report } = await runGate(config("long", [nodeCheck("long", script)]), {
      cwd: SCRATCH,
    });
    const lines = report.split("\n");
    expect(lines.slice(2, 4)).toEqual(["✖ long", "line 1"]);
    expect(lines.slice(42, 46)).toEqual([
      "line 40",
      "… 5 more lines (run the check alone to see all)",
      "",
      "gate: RED (long)",
    ]);
    expect(lines).toHaveLength(46);
  });

  it("reports a check that cannot start or is killed as red with the reason", async () => {
    const file = config("start", [nodeCheck("never", "process.exit(0)")]);
    const missing = join(SCRATCH, "no-such-dir");
    expect(await runGate(file, { cwd: missing })).toEqual({
      report: "✖ never\n\n✖ never\ncannot run: spawn /bin/sh ENOENT\n\ngate: RED (never)",
      green: false,
      red: ["never"],
      unjudged: true,
    });
    const killed = config("killed", [{ id: "killed", run: "echo before; kill -9 $$" }]);
    expect((await runGate(killed, { cwd: SCRATCH })).report).toBe(
      "✖ killed\n\n✖ killed\nbefore\nkilled by SIGKILL\n\ngate: RED (killed)",
    );
  });

  it("refuses before running anything", async () => {
    const marker = join(SCRATCH, "ran");
    const file = config("refuse", [{ id: "touch", run: `touch ${JSON.stringify(marker)}` }]);
    expect(await refusalOf(file, { only: [] })).toBe(
      "unknown check id(s): (none given); valid: touch",
    );
    expect(await refusalOf(file, { only: ["nope"] })).toBe(
      "unknown check id(s): nope; valid: touch",
    );
    expect(await refusalOf("missing.json", { cwd: SCRATCH })).toBe(
      "gate: no config at missing.json; create it or pass --config",
    );
    expect(await refusalOf(file, { phase: "static" })).toBe(
      "--phase static selects no check (touch is exec)",
    );
    expect(await refusalOf(file, { phase: "static", only: ["touch"] })).toBe(
      "--phase static with --only selects no check (touch is exec)",
    );
    expect(existsSync(marker)).toBe(false);
    expect((await runGate(file, { only: ["touch"] })).green).toBe(true);
    expect(existsSync(marker)).toBe(true);
  });

  it("needs the CLI entry script only when the phase selects a built-in", async () => {
    const file = config("phase-entry", [
      { id: "feature-map", use: "aletha/map-lint" },
      { id: "unit", run: "exit 0" },
    ]);
    const argv = process.argv;
    process.argv = [process.execPath];
    try {
      expect(await runGate(file, { cwd: SCRATCH, phase: "exec" })).toEqual({
        report: "✔ unit\n\ngate: GREEN",
        green: true,
        red: [],
      });
      expect(await refusalOf(file, { cwd: SCRATCH, phase: "static" })).toBe(
        "gate: check feature-map runs the aletha CLI, but no entry script is known; pass cliEntry",
      );
    } finally {
      process.argv = argv;
    }
  });
});

/** Prints each argument on its own line and exits 1, so the report shows what `{files}` became. */
const PRINT_ARGS =
  'node -e "for (const file of process.argv.slice(1)) console.log(file); process.exit(1)" {files}';

describe("--changed", () => {
  const repo = makeRepo("changed", {
    ".gitignore": "ignored.md\n",
    "a.md": "a\n",
    "b.md": "b\n",
    "gone.md": "gone\n",
    "old.md": "old\n",
    "keep.md": "keep\n",
    "src/code.ts": "export {};\n",
  });
  // A commit on main after the branch point: changed on main only, so never listed.
  git(repo, "switch", "-q", "main");
  writeFiles(repo, { "keep.md": "keep, changed on main\n" });
  git(repo, "commit", "-q", "-am", "main moves on");
  git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(repo, "switch", "-q", "feature");
  writeFiles(repo, { "a.md": "a, committed\n" });
  git(repo, "rm", "-q", "gone.md");
  git(repo, "commit", "-q", "-am", "feature work");
  git(repo, "mv", "old.md", "renamed.md");
  writeFiles(repo, {
    "b.md": "b, not staged\n",
    "it's here.md": "untracked\n",
    "-dash.md": "untracked\n",
    "$' odd.md": "untracked\n",
    "ignored.md": "ignored\n",
  });
  const checks = config("changed", [
    { id: "list", files: ["**/*.md"], run: "exit 1", changed: PRINT_ARGS },
    { id: "ts", files: ["**/*.ts"], run: "exit 1" },
    { id: "always", run: "exit 0" },
    { id: "whole", files: ["*.md"], run: "echo whole run; exit 1" },
  ]);

  it("changed: hands committed, uncommitted and untracked files to {files}, skips checks with none", () => {
    expect(gateRun(["--changed", "--config", checks], repo)).toEqual({
      code: 1,
      stdout: [
        "✖ list",
        "– ts (no changed files)",
        "✔ always",
        "✖ whole",
        "",
        "✖ list",
        "$' odd.md",
        "./-dash.md",
        "a.md",
        "b.md",
        "it's here.md",
        "renamed.md",
        "",
        "✖ whole",
        "whole run",
        "",
        "gate: RED (list, whole)",
        "",
      ].join("\n"),
      stderr: "",
    });
  });

  it("changed: --only selects first; a run with every check skipped is green", () => {
    expect(gateRun(["--changed", "--only", "always,ts", "--config", checks], repo).stdout).toBe(
      "– ts (no changed files)\n✔ always\n\ngate: GREEN\n",
    );
    expect(gateRun(["--changed", "--only", "ts", "--config", checks], repo)).toEqual({
      code: 0,
      stdout: "– ts (no changed files)\n\ngate: GREEN\n",
      stderr: "",
    });
    expect(gateRun(["--only", "ts", "--config", checks], repo).stdout).toMatch(/^✖ ts\n/);
  });

  it("changed: --phase selects with --only, then --changed decides per selected check", () => {
    const phased = config("changed-phase", [
      { id: "md", phase: "static", files: ["**/*.md"], run: "exit 0" },
      { id: "ts", phase: "static", files: ["**/*.ts"], run: "exit 1" },
      { id: "tests", files: ["**/*.md"], run: "echo tests ran; exit 1" },
    ]);
    expect(gateRun(["--changed", "--phase", "static", "--config", phased], repo)).toEqual({
      code: 0,
      stdout: "✔ md\n– ts (no changed files)\n\ngate: GREEN\n",
      stderr: "",
    });
    const tsOnly = ["--changed", "--phase", "static", "--only", "ts", "--config", phased];
    expect(gateRun(tsOnly, repo).stdout).toBe("– ts (no changed files)\n\ngate: GREEN\n");
    expect(gateRun(["--changed", "--phase", "exec", "--config", phased], repo).stdout).toBe(
      "✖ tests\n\n✖ tests\ntests ran\n\ngate: RED (tests)\n",
    );
  });

  it("changed: measures from --base, so earlier commits drop out", () => {
    const result = gateRun(
      ["--changed", "--base", "HEAD", "--only", "list", "--config", checks],
      repo,
    );
    expect(result.stdout).toBe(
      "✖ list\n\n✖ list\n$' odd.md\n./-dash.md\nb.md\nit's here.md\nrenamed.md\n\ngate: RED (list)\n",
    );
  });

  it("changed: refuses on stderr, running nothing, when the changed files cannot be listed", async () => {
    const marker = join(SCRATCH, "changed-ran");
    const touch = config("changed-touch", [{ id: "touch", run: `touch '${marker}'` }]);
    const refused = (args: string[], cwd: string, message: string) => {
      expect(gateRun([...args, "--config", touch], cwd)).toEqual({
        code: 1,
        stdout: "",
        stderr: `${message}\n`,
      });
    };
    refused(
      ["--changed"],
      SCRATCH,
      "gate: --changed needs a git work tree; the working directory is not in one",
    );
    refused(
      ["--changed"],
      join(repo, "src"),
      "gate: --changed runs from the work tree's top level; the working directory is src/ below it",
    );
    refused(
      ["--changed", "--base", "refs/remotes/origin/nope"],
      repo,
      "gate: base refs/remotes/origin/nope does not resolve to a commit; run git fetch or pass --base <ref>",
    );
    const unrelated = git(repo, "commit-tree", git(repo, "mktree"), "-m", "unrelated");
    refused(
      ["--changed", "--base", unrelated],
      repo,
      `gate: ${unrelated} and HEAD have no merge base; fetch more history or pass another --base`,
    );
    refused(["--base", "HEAD"], repo, "gate: --base needs --changed");
    expect(await refusalOf(touch, { cwd: repo, env: ENV, changed: true, base: "-h" })).toBe(
      "gate: base -h does not resolve to a commit; run git fetch or pass --base <ref>",
    );
    expect(existsSync(marker)).toBe(false);
  });
});

/** This repo's policy with `base` set, or without it when null. */
function policyText(base: string | null): string {
  const policy = JSON.parse(readFileSync(join(REPO_ROOT, ".aletha/policy.json"), "utf8")) as Record<
    string,
    unknown
  >;
  if (base === null) delete policy.base;
  else policy.base = base;
  return `${JSON.stringify(policy, null, 2)}\n`;
}

describe("policy base", () => {
  // No remote: `trunk` with the policy, then `feature` with one committed change.
  const baseFiles = {
    ".aletha/policy.json": policyText("refs/heads/trunk"),
    "a.md": "a\n",
    "b.md": "b\n",
  };
  const repo = makeRepo("policy-base", baseFiles, "trunk");
  writeFiles(repo, { "a.md": "a, on the branch\n" });
  git(repo, "commit", "-q", "-am", "feature work");
  const list = config("policy-base", [
    { id: "list", files: ["**/*.md"], run: "exit 1", changed: PRINT_ARGS },
  ]);
  const listed = "✖ list\n\n✖ list\na.md\n\ngate: RED (list)\n";

  it("--changed without --base lists the files changed since the policy base", () => {
    expect(gateRun(["--changed", "--config", list], repo)).toEqual({
      code: 1,
      stdout: listed,
      stderr: "",
    });
  });

  it("--base still overrides the policy base", () => {
    expect(gateRun(["--changed", "--base", "HEAD", "--config", list], repo).stdout).toBe(
      "– list (no changed files)\n\ngate: GREEN\n",
    );
  });

  it("--changed reads the base from the judge's policy, not the judged tree's", () => {
    const judge = join(SCRATCH, "policy-base-judge");
    writeFiles(judge, { ".aletha/policy.json": policyText("refs/heads/trunk") });
    const tree = join(SCRATCH, "policy-base-tree");
    cpSync(repo, tree, { recursive: true });
    writeFiles(tree, { ".aletha/policy.json": policyText("refs/heads/nope") });
    git(tree, "commit", "-q", "-am", "the tree names another base");
    // The tree's own base (refs/heads/nope) would be refused; the judge's lists its change.
    expect(gateRun(["--changed", "--root", tree, "--config", list], judge)).toEqual({
      code: 1,
      stdout: listed,
      stderr: "",
    });
  });

  it("without a base in the policy and without origin/main the refusal names refs/remotes/origin/main", () => {
    const plain = join(SCRATCH, "policy-base-none");
    cpSync(repo, plain, { recursive: true });
    writeFiles(plain, { ".aletha/policy.json": policyText(null) });
    expect(gateRun(["--changed", "--config", list], plain)).toEqual({
      code: 1,
      stdout: "",
      stderr:
        "gate: base refs/remotes/origin/main does not resolve to a commit; run git fetch or pass --base <ref>\n",
    });
  });

  it("an unreadable policy stops --changed before a check runs; --base or no file does not", async () => {
    const broken = join(SCRATCH, "policy-base-broken");
    cpSync(repo, broken, { recursive: true });
    writeFiles(broken, { ".aletha/policy.json": "{ not json\n" });
    const marker = join(SCRATCH, "policy-base-ran");
    const touch = config("policy-base-touch", [{ id: "touch", run: `touch '${marker}'` }]);
    const refused = await refusalOf(touch, { cwd: broken, env: ENV, changed: true });
    expect(refused).toMatch(
      /^gate: the default base comes from \.aletha\/policy\.json, which cannot be used:\n {2}.+\nfix the policy \(aletha policy check\) or pass --base <ref>$/,
    );
    expect(existsSync(marker)).toBe(false);
    const given = await runGate(touch, { cwd: broken, env: ENV, changed: true, base: "HEAD~1" });
    expect(given.green).toBe(true);
    expect(existsSync(marker)).toBe(true);
    rmSync(marker);
    rmSync(join(broken, ".aletha/policy.json"));
    // No policy file at all: the default ref, as before; this repo has no origin/main.
    expect(await refusalOf(touch, { cwd: broken, env: ENV, changed: true })).toBe(
      "gate: base refs/remotes/origin/main does not resolve to a commit; run git fetch or pass --base <ref>",
    );
    expect(existsSync(marker)).toBe(false);
  });
});

describe("--edited", () => {
  const tree = join(SCRATCH, "edited-tree");
  writeFiles(tree, { "a.md": "a\n", "src/b.ts": "export {};\n", "src/c.md": "c\n" });
  writeFiles(SCRATCH, { "edited-outside.md": "outside\n" });
  symlinkSync("a.md", join(tree, "link.md"));
  // A directory link out of the tree: a path through it resolves outside and is dropped.
  symlinkSync("../..", join(tree, "src", "out"));
  const checks = config("edited", [
    { id: "docs", files: ["**/*.md"], run: "exit 1", edit: PRINT_ARGS },
    { id: "plain", run: "exit 1" },
    { id: "all", run: "exit 1", edit: PRINT_ARGS },
    { id: "map", use: "aletha/map-lint" },
  ]);

  it("edited: runs only the rows with edit, over the edited regular files in the tree its globs match", () => {
    const paths = ["src/b.ts", "a.md", "src", "link.md", "missing.md", "../edited-outside.md"];
    paths.push("src/out/edited-outside.md");
    expect(gateRun(["--config", checks, "--edited", ...paths, join(tree, "a.md")], tree)).toEqual({
      code: 1,
      stdout: [
        "✖ docs",
        "✖ all",
        "",
        "✖ docs",
        "a.md",
        "",
        "✖ all",
        "a.md",
        "src/b.ts",
        "",
        "gate: RED (docs, all)",
        "",
      ].join("\n"),
      stderr: "",
    });
  });

  it("edited: resolves a path against the working directory, also with --root, and skips a row left without files", () => {
    const args = ["--config", checks, "--root", "edited-tree", "--only", "docs", "--edited"];
    expect(gateRun([...args, "edited-tree/src/c.md"], SCRATCH).stdout).toBe(
      "✖ docs\n\n✖ docs\nsrc/c.md\n\ngate: RED (docs)\n",
    );
    expect(gateRun([...args, "edited-tree/src/b.ts"], SCRATCH).stdout).toBe(
      "– docs (no edited files)\n\ngate: GREEN\n",
    );
  });

  it("edited: refuses no path, and --changed, --fix or --phase with it, running nothing", async () => {
    const options = { cwd: tree, env: ENV };
    expect(await refusalOf(checks, { ...options, edited: [] })).toBe(
      "gate: --edited needs at least one path",
    );
    const clash = (flag: string) =>
      `gate: --edited and ${flag} exclude each other; --edited runs the edit command of each row over the edited files`;
    expect(await refusalOf(checks, { ...options, edited: ["a.md"], changed: true })).toBe(
      clash("--changed"),
    );
    expect(await refusalOf(checks, { ...options, edited: ["a.md"], fix: true })).toBe(
      clash("--fix"),
    );
    expect(await refusalOf(checks, { ...options, edited: ["a.md"], phase: "static" })).toBe(
      clash("--phase"),
    );
    expect(gateRun(["--config", checks, "--edited"], tree)).toMatchObject({ code: 1, stdout: "" });
  });

  it("edited: refuses a run in which no selected check has an edit command, naming them", async () => {
    const options = { cwd: tree, env: ENV, edited: ["a.md"] };
    expect(await refusalOf(checks, { ...options, only: ["plain", "map"] })).toBe(
      "gate: --edited: no selected check has an edit command (plain, map)",
    );
  });
});

describe("--root", () => {
  // The judge (the caller's directory, holding the config) and the judged tree are siblings, so a
  // relative --root shows what it resolves against; only the tree holds `judged-tree.txt`.
  const judge = join(SCRATCH, "root-judge");
  const tree = join(SCRATCH, "root-tree");
  writeFiles(judge, { "keep.txt": "judge\n" });
  writeFiles(tree, {
    "judged-tree.txt": "tree\n",
    // A permissive config of the judged tree's own: never read.
    ".aletha/gate.json": JSON.stringify({ schema: 1, checks: [{ id: "own", run: "exit 0" }] }),
  });
  /** Prints the working directory and both variables, one per line, and exits 1. */
  const WHERE = {
    id: "where",
    run: 'pwd -P; echo "$ALETHA_GATE_ROOT"; echo "$ALETHA_GATE_JUDGE"; exit 1',
  };
  /** The report of `WHERE` (after `before`): its working directory, then both variables. */
  const shown = (dir: string, variables: [string, string], before = "") =>
    `${before}✖ where\n\n✖ where\n${dir}\n${variables.join("\n")}\n\ngate: RED (where)`;

  it("root: checks run in the judged tree with the caller's config; the variables name both", async () => {
    const file = config("root-run", [{ id: "judged-tree", run: "test -f judged-tree.txt" }, WHERE]);
    const result = await runGate(file, { cwd: judge, root: "../root-tree", env: ENV });
    expect(result.report).toBe(shown(tree, [tree, judge], "✔ judged-tree\n"));
    expect(gateRun(["--config", file, "--root", "../root-tree"], judge).stdout).toBe(
      `${result.report}\n`,
    );
  });

  it("root: without --root both variables name the working directory", async () => {
    const result = await runGate(config("root-none", [WHERE]), { cwd: judge, env: ENV });
    expect(result.report).toBe(shown(judge, [judge, judge]));
  });

  it("root: inherited ALETHA_GATE_ROOT and ALETHA_GATE_JUDGE are overridden, with and without --root", async () => {
    const env = { ...ENV, ALETHA_GATE_ROOT: "/nowhere", ALETHA_GATE_JUDGE: "/nowhere" };
    const file = config("root-inherited", [WHERE]);
    expect((await runGate(file, { cwd: judge, root: tree, env })).report).toBe(
      shown(tree, [tree, judge]),
    );
    expect((await runGate(file, { cwd: judge, env })).report).toBe(shown(judge, [judge, judge]));
  });

  it("root: the config comes from the caller's directory, never from the root", async () => {
    expect(await refusalOf(".aletha/gate.json", { cwd: judge, root: tree, env: ENV })).toBe(
      "gate: no config at .aletha/gate.json; create it or pass --config",
    );
    expect(gateRun(["--root", "../root-tree"], judge)).toEqual({
      code: 1,
      stdout: "",
      stderr: "gate: no config at .aletha/gate.json; create it or pass --config\n",
    });
  });

  it("root: a missing root, a root that is a file, and an empty root are refused before any check runs", async () => {
    const marker = join(SCRATCH, "root-ran");
    const touch = config("root-touch", [{ id: "touch", run: `touch '${marker}'` }]);
    const refusals: [string, string][] = [
      ["../no-such-tree", "gate: --root ../no-such-tree is not a directory"],
      ["keep.txt", "gate: --root keep.txt is not a directory"],
      ["keep.txt/below", "gate: --root keep.txt/below is not a directory"],
      ["", "gate: --root needs a directory"],
    ];
    for (const [root, message] of refusals) {
      expect(await refusalOf(touch, { cwd: judge, root, env: ENV })).toBe(message);
      expect(gateRun(["--config", touch, "--root", root], judge)).toEqual({
        code: 1,
        stdout: "",
        stderr: `${message}\n`,
      });
    }
    expect(existsSync(marker)).toBe(false);
  });

  it("root: --only, --phase and the budget select from the caller's config", async () => {
    const file = config(
      "root-select",
      [
        { id: "static-tree", phase: "static", run: "test -f judged-tree.txt" },
        { id: "exec-red", run: "exit 1" },
        { id: "static-slow", phase: "static", run: "sleep 30" },
      ],
      { budgetSeconds: 1 },
    );
    const options = { cwd: judge, root: "../root-tree", env: ENV };
    expect(await runGate(file, { ...options, phase: "static", only: ["static-tree"] })).toEqual({
      report: "✔ static-tree\n\ngate: GREEN",
      green: true,
      red: [],
    });
    const { report, outOfBudget } = await runGate(file, { ...options, phase: "static" });
    expect(report).toMatch(
      /^✔ static-tree\n✖ static-slow\n\n✖ static-slow\ntimed out after the gate's budget of 1 s\n/,
    );
    // Nothing that finished is red: the run names the check the budget cut off.
    expect(outOfBudget).toEqual(["static-slow"]);
    // `exec-red` finished red: the run has a verdict, so it names none.
    const both = await runGate(file, options);
    expect(both.report).toContain("✖ exec-red\n✖ static-slow\n");
    expect(both.outOfBudget).toBeUndefined();
    expect(await refusalOf(file, { ...options, only: ["own"] })).toBe(
      "unknown check id(s): own; valid: static-tree, exec-red, static-slow",
    );
  });

  it("root: --changed lists the changed files of the root's repository while the caller sits elsewhere", () => {
    const repo = makeRepo("root-changed", { "a.md": "a\n", "b.md": "b\n" });
    writeFiles(repo, { "a.md": "a, changed\n", "new.md": "untracked\n" });
    const file = config("root-changed", [
      { id: "list", files: ["**/*.md"], run: "exit 1", changed: PRINT_ARGS },
    ]);
    expect(gateRun(["--changed", "--config", file, "--root", "../root-changed"], judge)).toEqual({
      code: 1,
      stdout: "✖ list\n\n✖ list\na.md\nnew.md\n\ngate: RED (list)\n",
      stderr: "",
    });
    // The caller's directory is no work tree: without --root the same run refuses.
    expect(gateRun(["--changed", "--config", file], judge).stderr).toBe(
      "gate: --changed needs a git work tree; the working directory is not in one\n",
    );
  });

  it("root: --changed refuses naming --root when the root is no work tree, below its top level, or lacks the base", () => {
    const repo = makeRepo("root-changed-below", { "sub/a.md": "a\n" });
    const file = config("root-changed-refused", [{ id: "never", run: "exit 0" }]);
    const refused = (args: string[], message: string) => {
      expect(gateRun(["--changed", "--config", file, ...args], judge)).toEqual({
        code: 1,
        stdout: "",
        stderr: `${message}\n`,
      });
    };
    refused(
      ["--root", "../root-tree"],
      "gate: --changed needs a git work tree; --root ../root-tree is not in one",
    );
    refused(
      ["--root", join(repo, "sub")],
      `gate: --changed runs from the work tree's top level; --root ${join(repo, "sub")} is sub/ below it`,
    );
    refused(
      ["--root", "../root-changed-below", "--base", "refs/remotes/origin/nope"],
      "gate: base refs/remotes/origin/nope does not resolve to a commit in --root ../root-changed-below; run git fetch or pass --base <ref>",
    );
    const unrelated = git(repo, "commit-tree", git(repo, "mktree"), "-m", "unrelated");
    refused(
      ["--root", "../root-changed-below", "--base", unrelated],
      `gate: ${unrelated} and HEAD have no merge base in --root ../root-changed-below; fetch more history or pass another --base`,
    );
  });

  it(
    "root: aletha/map-lint lints the root's maps and aletha/map-drift measures the root's history",
    { timeout: 60_000 },
    () => {
      const map = ".agents/skills/verify-demo/features/greet.md";
      const repo = makeRepo("root-maps", join(REPO_ROOT, "fixtures/feature-map/repo"));
      const file = config("root-maps", [
        { id: "feature-map", use: "aletha/map-lint" },
        { id: "map-drift", use: "aletha/map-drift" },
      ]);
      const run = () => gateRun(["--config", file, "--root", "../root-maps"], judge);
      expect(run()).toEqual({
        code: 0,
        stdout: "✔ feature-map\n✔ map-drift\n\ngate: GREEN\n",
        stderr: "",
      });
      writeFiles(repo, { "src/greet/index.js": "export const greet = 'changed';\n" });
      git(repo, "commit", "-qam", "covered only");
      const drift = run();
      expect(drift.stdout).toMatch(/^✔ feature-map\n✖ map-drift\n/);
      expect(drift.stdout).toContain(map);
      writeFiles(repo, { [map]: `${readFileSync(join(repo, map), "utf8")}\nTODO\n` });
      expect(run().stdout).toMatch(
        new RegExp(`^✖ feature-map\\n[^]*${map.replaceAll(".", "\\.")}`),
      );
    },
  );
});

describe("budget", () => {
  const dir = join(SCRATCH, "budget");
  mkdirSync(dir);

  /**
   * A `node -e` check script that starts `sleep 30` outside the check's process group, holding
   * the output pipes open, and writes its PID to `pidFile`.
   */
  const escapeTo = (pidFile: string) =>
    `const c = require('node:child_process').spawn('sleep', ['30'], { detached: true, stdio: 'inherit' }); require('node:fs').writeFileSync('${pidFile}', String(c.pid) + '\\n'); c.unref()`;

  it("budget: a check still running at the end is killed with its process group; the rest is not run", async () => {
    const held = fifo(join(dir, "child.fifo"));
    const file = config("budget-slow", [
      { id: "slow", run: "exec 3>child.fifo; echo started; sleep 300 & echo $! > child.pid; wait" },
      { id: "skippable", files: ["*.nothing"], run: "exit 0" },
      { id: "after", run: "exit 0", fix: "never shown" },
    ]);
    const started = performance.now();
    const { report, green, outOfBudget } = await runGate(file, {
      cwd: dir,
      env: ENV,
      budgetSeconds: 3,
    });
    expect(performance.now() - started).toBeLessThan(25_000); // well below the 300 s sleep
    expect(green).toBe(false);
    expect(outOfBudget).toEqual(["slow", "skippable", "after"]);
    expect(report).toBe(
      [
        "✖ slow",
        "✖ skippable",
        "✖ after",
        "",
        "✖ slow",
        "started",
        "timed out after the gate's budget of 3 s",
        BUDGET_FIX,
        "",
        "✖ skippable",
        "not run: the gate's budget of 3 s was spent",
        "",
        "✖ after",
        "not run: the gate's budget of 3 s was spent",
        "",
        "gate: RED (slow, skippable, after)",
      ].join("\n"),
    );
    await gone(Number(readFileSync(join(dir, "child.pid"), "utf8")), held);
  });

  it("budget: what a finished check leaves running in its process group is killed", async () => {
    const held = fifo(join(dir, "leftover.fifo"));
    const file = config("budget-leftover", [
      { id: "leaves", run: "exec 3>leftover.fifo; sleep 300 & echo $! > leftover.pid" },
      { id: "next", run: "exit 0" },
    ]);
    const started = performance.now();
    expect(await runGate(file, { cwd: dir, env: ENV })).toEqual({
      report: "✔ leaves\n✔ next\n\ngate: GREEN",
      green: true,
      red: [],
    });
    expect(performance.now() - started).toBeLessThan(25_000); // well below the 300 s sleep
    await gone(Number(readFileSync(join(dir, "leftover.pid"), "utf8")), held);
  });

  it("budget: --budget overrides budgetSeconds, both ways", () => {
    const short = config("budget-short", [{ id: "nap", run: "sleep 1.5" }], { budgetSeconds: 1 });
    expect(gateRun(["--config", short, "--budget", "60"], dir)).toEqual({
      code: 0,
      stdout: "✔ nap\n\ngate: GREEN\n",
      stderr: "",
    });
    const long = config("budget-long", [{ id: "nap", run: "sleep 30" }], { budgetSeconds: 600 });
    const result = gateRun(["--config", long, "--budget", "1"], dir);
    expect(result.code).toBe(1);
    expect(result.stdout).toMatch(/^✖ nap\n\n✖ nap\ntimed out after the gate's budget of 1 s\n/);
  });

  it("budget: covers only the checks of the selected phase", () => {
    const mixed = config(
      "budget-phase",
      [
        { id: "slow", run: "sleep 30" },
        { id: "fast", phase: "static", run: "exit 0" },
      ],
      { budgetSeconds: 1 },
    );
    expect(gateRun(["--config", mixed, "--phase", "static"], dir)).toEqual({
      code: 0,
      stdout: "✔ fast\n\ngate: GREEN\n",
      stderr: "",
    });
    expect(gateRun(["--config", mixed, "--phase", "exec"], dir).stdout).toBe(
      "✖ slow\n\n✖ slow\ntimed out after the gate's budget of 1 s\n" +
        `${BUDGET_FIX}\n\ngate: RED (slow)\n`,
    );
  });

  it("budget: refuses a --budget that is not a whole number of seconds of at least 1", async () => {
    const file = config("budget-refuse", [{ id: "ok", run: "exit 0" }]);
    const message = (shown: string) =>
      `gate: --budget must be a whole number of seconds, at least 1, not ${shown}\n`;
    for (const [value, shown] of [
      ["0", '"0"'],
      ["1.5", '"1.5"'],
      ["abc", '"abc"'],
      ["", '""'],
      ["-1", '"-1"'],
    ] as const) {
      expect(gateRun(["--config", file, `--budget=${value}`], dir)).toEqual({
        code: 1,
        stdout: "",
        stderr: message(shown),
      });
    }
    expect(await refusalOf(file, { budgetSeconds: 2.5 })).toBe(message("2.5").trimEnd());
  });

  it("budget: a process that leaves the check's group does not hold the gate", async () => {
    const file = config("budget-escape", [
      nodeCheck("escapes", escapeTo("escaped.pid")),
      { id: "next", run: "exit 0" },
    ]);
    const started = performance.now();
    try {
      expect(await runGate(file, { cwd: dir, env: ENV, budgetSeconds: 20 })).toEqual({
        report: "✔ escapes\n✔ next\n\ngate: GREEN",
        green: true,
        red: [],
      });
      expect(performance.now() - started).toBeLessThan(15_000); // not the 30 s sleep, nor 20 s
    } finally {
      killFrom(join(dir, "escaped.pid"));
    }
  });

  it("budget: a red check's output is complete when its shell exits, while a process that left its group holds the pipes", async () => {
    // The test holds its own event loop, the gate's, until the check's shell has exited: the
    // shell's whole output (3,492 bytes, under the 4 KiB of the smallest pipe Linux hands out) is
    // then still unread in the pipe when the gate sees the exit, and the escaped `sleep` keeps the
    // pipes from closing, so the result is taken at the exit and must still hold every line.
    const shellPid = fifo(join(dir, "holds.pid"));
    const go = join(dir, "holds.go");
    const run = `node -e ${JSON.stringify(escapeTo("held.pid"))}; echo $$ > holds.pid; while [ ! -e holds.go ]; do sleep 0.01; done; seq 1 900; exit 3`;
    const file = config("budget-escape-output", [{ id: "holds", run }]);
    const started = performance.now();
    try {
      const gate = runGate(file, { cwd: dir, env: ENV, budgetSeconds: 20 });
      const shell = (await shellPid).trim();
      writeFileSync(go, "");
      const lock = new Int32Array(new SharedArrayBuffer(4));
      const until = performance.now() + 30_000;
      // A zombie: exited, not yet reaped by the gate's (held) loop.
      const zombie = () =>
        spawnSync("ps", ["-o", "stat=", "-p", shell], { encoding: "utf8" })
          .stdout.trim()
          .startsWith("Z");
      while (!zombie()) {
        if (performance.now() > until) throw new Error("the check's shell did not exit");
        Atomics.wait(lock, 0, 0, 10);
      }
      const lines = (await gate).report.split("\n");
      expect(lines.slice(0, 4)).toEqual(["✖ holds", "", "✖ holds", "1"]);
      expect(lines.slice(-4)).toEqual([
        "40",
        "… 860 more lines (run the check alone to see all)",
        "",
        "gate: RED (holds)",
      ]);
      expect(performance.now() - started).toBeLessThan(15_000); // not the 30 s sleep, nor 20 s
    } finally {
      killFrom(join(dir, "held.pid"));
    }
  });

  it("budget: a gate ended by SIGTERM kills the running check's group first", async () => {
    const pidFile = fifo(join(dir, "signal.pid"));
    const held = fifo(join(dir, "signal.fifo"));
    const file = config("budget-signal", [
      { id: "waits", run: "exec 3>signal.fifo; sleep 300 & echo $! > signal.pid; wait" },
    ]);
    const gate = spawn(process.execPath, [BIN, "gate", "run", "--config", file], {
      cwd: dir,
      env: ENV,
      stdio: "ignore",
    });
    const exited = new Promise<NodeJS.Signals | null>((done) => {
      gate.on("exit", (_code, signal) => {
        done(signal);
      });
    });
    const pid = Number(await pidFile);
    gate.kill("SIGTERM");
    expect(await exited).toBe("SIGTERM");
    await gone(pid, held);
  });

  it("budget: a SIGTERM raised while the check is being spawned still kills its group", async () => {
    // The gate's `spawn` raises SIGTERM the moment the check's shell exists, before `executeCheck`
    // continues: the narrowest window a signal from outside can hit (#215). The patched `spawn`
    // must be in place before the gate's modules load, hence the dynamic import. `exec sleep 300`
    // makes the group leader's PID the sleep's. The shell gets the FIFO's write end as its fd 3 at
    // spawn, before any signal can reach it, so the sleep holds it until it ends.
    const held = fifo(join(dir, "spawned.fifo"));
    const driver = [
      'import childProcess from "node:child_process";',
      'import { closeSync, openSync, writeFileSync } from "node:fs";',
      'import { syncBuiltinESMExports } from "node:module";',
      "const spawn = childProcess.spawn;",
      'const holder = openSync(process.argv[3], "w");',
      "childProcess.spawn = (command, args, options) => {",
      "  const child = spawn(command, args, { ...options, stdio: [...options.stdio, holder] });",
      "  closeSync(holder);",
      '  writeFileSync("spawned.pid", `${child.pid}\\n`);',
      '  process.kill(process.pid, "SIGTERM");',
      "  return child;",
      "};",
      "syncBuiltinESMExports();",
      "const { runGate } = await import(process.argv[1]);",
      "await runGate(process.argv[2]);",
    ].join("\n");
    const file = config("budget-spawn-signal", [{ id: "waits", run: "exec sleep 300" }]);
    const entry = pathToFileURL(join(import.meta.dirname, "index.ts")).href;
    const args = ["--input-type=module", "-e", driver, entry, file, join(dir, "spawned.fifo")];
    const gate = spawn(process.execPath, args, {
      cwd: dir,
      env: ENV,
      stdio: "ignore",
    });
    const exited = new Promise<NodeJS.Signals | null>((done) => {
      gate.on("exit", (_code, signal) => {
        done(signal);
      });
    });
    expect(await exited).toBe("SIGTERM");
    await gone(Number(readFileSync(join(dir, "spawned.pid"), "utf8")), held);
  });

  it("budget: a SIGTERM caught between two checks ends the gate by it, with no report and no check left running", async () => {
    // The patched `spawn` raises SIGTERM from the first check's `exit` event, ahead of the gate's
    // own listener: libuv dispatches it to JavaScript only on a later turn of the event loop
    // (later still when the kernel hands it to another of the process's threads, as under load),
    // after the gate went on to the second check (#217). With handlers removed at a check's end
    // a signal caught then was dropped and the gate went on; installed once around the loop, the
    // handler is there whenever it comes, kills the running group and the gate ends by SIGTERM.
    // The second check runs until it is killed, so the signal always finds it running. Every
    // spawned shell gets the FIFO's write end, which the driver also holds until it ends, so the
    // FIFO's end means the gate and every process of both checks are gone.
    const held = fifo(join(dir, "between.fifo"));
    const driver = [
      'import childProcess from "node:child_process";',
      'import { appendFileSync, openSync } from "node:fs";',
      'import { syncBuiltinESMExports } from "node:module";',
      "const spawn = childProcess.spawn;",
      'const holder = openSync(process.argv[3], "w");',
      "let spawned = 0;",
      "childProcess.spawn = (command, args, options) => {",
      "  const child = spawn(command, args, { ...options, stdio: [...options.stdio, holder] });",
      '  appendFileSync("between.pids", `${child.pid}\\n`);',
      "  spawned += 1;",
      '  if (spawned === 1) child.once("exit", () => process.kill(process.pid, "SIGTERM"));',
      "  return child;",
      "};",
      "syncBuiltinESMExports();",
      "const { runGate } = await import(process.argv[1]);",
      "process.stdout.write((await runGate(process.argv[2])).report);",
    ].join("\n");
    // A budget below vitest's timeout: should the signal be dropped again, the gate kills the
    // second check itself, prints its report and the test fails at once with nothing left behind.
    const checks = [
      { id: "first", run: "true" },
      { id: "second", run: "exec sleep 300" },
    ];
    const file = config("budget-between-checks", checks, { budgetSeconds: 30 });
    const entry = pathToFileURL(join(import.meta.dirname, "index.ts")).href;
    const args = ["--input-type=module", "-e", driver, entry, file, join(dir, "between.fifo")];
    const gate = spawn(process.execPath, args, { cwd: dir, env: ENV, stdio: "pipe" });
    const printed: string[] = [];
    gate.stdout.setEncoding("utf8").on("data", (text: string) => printed.push(text));
    const exited = new Promise<NodeJS.Signals | null>((done) => {
      gate.on("exit", (_code, signal) => {
        done(signal);
      });
    });
    expect(await exited).toBe("SIGTERM");
    expect(printed.join("")).toBe("");
    await held;
    const pids = readFileSync(join(dir, "between.pids"), "utf8").trim().split("\n");
    expect(pids.length).toBeGreaterThanOrEqual(1);
    for (const pid of pids) {
      const state = spawnSync("ps", ["-o", "stat=", "-p", pid], { encoding: "utf8" }).stdout;
      expect(state.trim() === "" || state.trim().startsWith("Z")).toBe(true);
    }
  });

  it("budget: a check whose spawn throws leaves no signal handler behind", async () => {
    // A `run` beyond the kernel's argument limit (128 KiB per argument on Linux, 1 MiB in all on
    // macOS): Node's `spawn` throws `E2BIG` instead of emitting an error.
    const file = config("budget-spawn-throws", [{ id: "huge", run: `: ${"x".repeat(4 << 20)}` }]);
    const before = process.listenerCount("SIGTERM");
    await expect(runGate(file, { cwd: dir, env: ENV })).rejects.toThrow(/E2BIG/);
    expect(process.listenerCount("SIGTERM")).toBe(before);
  });
});

describe("--fix", () => {
  const dir = join(SCRATCH, "fix");
  mkdirSync(dir);

  /** A new directory under the describe's own. */
  const fresh = (name: string) => {
    const sub = join(dir, name);
    mkdirSync(sub);
    return sub;
  };

  /** Check `id` is green once `<id>.fixed` exists; its autofix logs `id` to `order.txt`, then creates it. */
  const fixable = (id: string, extra: object = {}) => ({
    id,
    run: `test -f ${id}.fixed`,
    autofix: `echo ${id} >> order.txt && touch ${id}.fixed`,
    ...extra,
  });

  const REFUSAL = "gate: --fix writes the tree it judges; run it without --root";

  it("--fix: runs every autofix in file order before the first check, in the cwd with the checks' environment; the report shows none of it", async () => {
    const cwd = fresh("order");
    const file = config("fix-order", [
      fixable("a", { autofix: "echo a >> order.txt && touch a.fixed; echo noisy; exit 3" }),
      { id: "before", run: "test -f b.fixed" },
      fixable("b"),
      {
        id: "env",
        run: "exit 0",
        autofix: 'echo "$ALETHA_GATE_ROOT $ALETHA_GATE_JUDGE $NO_COLOR" > env.txt',
      },
    ]);
    expect(await runGate(file, { cwd, env: ENV, fix: true })).toEqual({
      report: "✔ a\n✔ before\n✔ b\n✔ env\n\ngate: GREEN",
      green: true,
      red: [],
      fixes: 3,
    });
    expect(readFileSync(join(cwd, "order.txt"), "utf8")).toBe("a\nb\n");
    expect(readFileSync(join(cwd, "env.txt"), "utf8")).toBe(`${cwd} ${cwd} 1\n`);
  });

  it("--fix: runs only the autofix of the checks --only and --phase select", async () => {
    const checks = [fixable("a"), fixable("b", { phase: "static" }), fixable("c")];
    const file = config("fix-select", checks);
    const only = fresh("only");
    const named = await runGate(file, { cwd: only, env: ENV, fix: true, only: ["c", "b"] });
    expect(named.report).toBe("✔ b\n✔ c\n\ngate: GREEN");
    expect(readFileSync(join(only, "order.txt"), "utf8")).toBe("b\nc\n");
    const phase = fresh("phase");
    const exec = await runGate(file, { cwd: phase, env: ENV, fix: true, phase: "exec" });
    expect(exec.report).toBe("✔ a\n✔ c\n\ngate: GREEN");
    expect(readFileSync(join(phase, "order.txt"), "utf8")).toBe("a\nc\n");
  });

  it("--fix: an autofix that fails or cannot run is ignored; its check decides, as without --fix", async () => {
    const file = config("fix-failing", [
      { id: "broken", run: "test -f never", fix: "repair it", autofix: "echo oops; exit 9" },
      { id: "missing", run: "exit 0", autofix: "no-such-command-anywhere" },
    ]);
    const cwd = fresh("failing");
    const fixed = await runGate(file, { cwd, env: ENV, fix: true });
    expect(fixed).toEqual({
      report: "✖ broken\n✔ missing\n\n✖ broken\n(no output)\nfix: repair it\n\ngate: RED (broken)",
      green: false,
      red: ["broken"],
      fixes: 2,
    });
    const { report, green, red } = fixed;
    expect({ report, green, red }).toEqual(await runGate(file, { cwd, env: ENV }));
  });

  it("--fix: without it no autofix runs and the report is byte for byte the one without autofix, also with --durations", async () => {
    const red = { id: "red", run: "test -f red.fixed", fix: "aletha gate run --fix" };
    const zero = { id: "zero", run: "exit 0" };
    const plain = config("fix-plain", [red, zero]);
    const unused = config("fix-unused", [
      { ...red, autofix: "touch red.fixed" },
      { ...zero, autofix: "touch zero.fixed" },
    ]);
    const cwd = fresh("without");
    for (const durations of [false, true]) {
      const run = (file: string) =>
        runGate(file, { cwd, env: ENV, durations, clock: clockOf(0, 1500, 2000, 2250) });
      const expected = await run(plain);
      expect(expected.green).toBe(false);
      expect(await run(unused)).toEqual(expected);
    }
    expect(existsSync(join(cwd, "red.fixed")) || existsSync(join(cwd, "zero.fixed"))).toBe(false);
    const cli = gateRun(["--config", unused], cwd);
    expect(cli).toEqual(gateRun(["--config", plain], cwd));
    expect(cli.stdout).toBe(
      "✖ red\n✔ zero\n\n✖ red\n(no output)\nfix: aletha gate run --fix\n\ngate: RED (red)\n",
    );
  });

  it("--fix: refused with --root before anything runs, also when the root is no directory", async () => {
    const cwd = fresh("root");
    const file = config("fix-root", [fixable("a")]);
    expect(await refusalOf(file, { cwd, root: ".", fix: true })).toBe(REFUSAL);
    expect(await refusalOf(file, { cwd, root: "missing", fix: true })).toBe(REFUSAL);
    expect(gateRun(["--config", file, "--fix", "--root", "."], cwd)).toEqual({
      code: 1,
      stdout: "",
      stderr: `${REFUSAL}\n`,
    });
    expect(existsSync(join(cwd, "order.txt"))).toBe(false);
    expect(gateRun(["--config", file, "--fix"], cwd)).toEqual({
      code: 0,
      stdout: "✔ a\n\ngate: GREEN\n",
      stderr: "",
    });
  });

  it("--fix: with no autofix among the selected checks, says so on stderr; the report is unchanged", async () => {
    const cwd = fresh("none");
    const file = config("fix-none", [fixable("a"), { id: "plain", run: "exit 0" }]);
    expect(await runGate(file, { cwd, env: ENV, fix: true, only: ["plain"] })).toEqual({
      report: "✔ plain\n\ngate: GREEN",
      green: true,
      red: [],
      fixes: 0,
    });
    expect(gateRun(["--config", file, "--fix", "--only", "plain"], cwd)).toEqual({
      code: 0,
      stdout: "✔ plain\n\ngate: GREEN\n",
      stderr: "gate: --fix: no selected check has an autofix command; nothing was repaired\n",
    });
    expect(existsSync(join(cwd, "order.txt"))).toBe(false);
  });

  it("--fix: a hanging autofix is killed with its process group when the budget ends; no check runs", async () => {
    const cwd = fresh("hang");
    const held = fifo(join(cwd, "fix.fifo"));
    const autofix = "exec 3>fix.fifo; echo started; sleep 300 & echo $! > fix.pid; wait";
    const file = config("fix-hang", [
      { id: "first", run: "exit 0" },
      { id: "hangs", run: "exit 0", autofix },
      fixable("later"),
    ]);
    const started = performance.now();
    const run = await runGate(file, { cwd, env: ENV, fix: true, budgetSeconds: 2 });
    expect(performance.now() - started).toBeLessThan(25_000); // well below the 300 s sleep
    const { report, green, fixes } = run;
    expect(green).toBe(false);
    expect(run.outOfBudget).toEqual(["first", "hangs", "later"]);
    expect(fixes).toBe(1); // the fix of `later` never starts
    expect(report).toBe(
      [
        "✖ first",
        "✖ hangs",
        "✖ later",
        "",
        "✖ first",
        "not run: the gate's budget of 2 s was spent",
        "",
        "✖ hangs",
        "not run: its autofix timed out after the gate's budget of 2 s",
        'fix: make the autofix faster or raise "budgetSeconds" (or pass --budget <s>)',
        "",
        "✖ later",
        "not run: the gate's budget of 2 s was spent",
        "",
        "gate: RED (first, hangs, later)",
      ].join("\n"),
    );
    expect(existsSync(join(cwd, "order.txt"))).toBe(false);
    await gone(Number(readFileSync(join(cwd, "fix.pid"), "utf8")), held);
  });

  it("--fix: with --changed, a check --changed skips still gets its autofix", async () => {
    const repo = makeRepo("fix-changed", { "README.md": "# x\n" });
    const file = config("fix-changed", [fixable("docs", { files: ["*.md"], run: "exit 0" })]);
    const run = await runGate(file, { cwd: repo, env: ENV, fix: true, changed: true });
    expect(run).toEqual({
      report: "– docs (no changed files)\n\ngate: GREEN",
      green: true,
      red: [],
      fixes: 1,
    });
    expect(existsSync(join(repo, "docs.fixed"))).toBe(true);
  });
});

/** A clock that returns `readings` (milliseconds) one per call and fails when read once more. */
function clockOf(...readings: number[]): () => number {
  let next = 0;
  return () => {
    const reading = readings[next++];
    if (reading === undefined) throw new Error(`clock read ${String(next)} times`);
    return reading;
  };
}

const numbered = (count: number) =>
  Array.from({ length: count }, (_, i) => `line ${String(i + 1)}`).join("\n");
/** Check outputs and exit codes that exercise every branch of the report. */
const REPORT_CASES: { id: string; code: number; output: string; fix?: string }[] = [
  { id: "green", code: 0, output: "printed, but green\n" },
  { id: "silent", code: 1, output: "" },
  { id: "blank", code: 1, output: " \r\n\n" },
  { id: "ansi", code: 2, output: "\u001b[1mbold\u001b[0m\r\n  kept indent\r\n\n", fix: "fix it" },
  { id: "forty", code: 1, output: `${numbered(40)}\n` },
  { id: "forty-one", code: 1, output: numbered(41), fix: "split it" },
  { id: "many", code: 1, output: numbered(120) },
];
/**
 * The report of `REPORT_CASES`, in the layout Stage 0's runner printed and that the product kept
 * byte for byte (compared with it until #404 deleted the runner): a status line per check, then
 * each red check's output, at most 40 lines without ANSI codes or CRLF, `(no output)` for none,
 * and its `fix:` line, then the verdict.
 */
const REPORT_RED = [
  "✔ green\n✖ silent\n✖ blank\n✖ ansi\n✖ forty\n✖ forty-one\n✖ many",
  "✖ silent\n(no output)",
  "✖ blank\n(no output)",
  "✖ ansi\nbold\n  kept indent\nfix: fix it",
  `✖ forty\n${numbered(40)}`,
  `✖ forty-one\n${numbered(40)}\n… 1 more lines (run the check alone to see all)\nfix: split it`,
  `✖ many\n${numbered(40)}\n… 80 more lines (run the check alone to see all)`,
  "gate: RED (silent, blank, ansi, forty, forty-one, many)",
].join("\n\n");

describe("the report layout", () => {
  /** The product's result for `cases`, each check printing its output with `cat`. */
  function product(name: string, cases: typeof REPORT_CASES) {
    const checks = cases.map(({ id, code, output, fix }) => {
      writeFileSync(join(SCRATCH, `${id}.out`), output);
      return {
        id,
        run: `cat ${id}.out; exit ${String(code)}`,
        ...(fix === undefined ? {} : { fix }),
      };
    });
    return runGate(config(name, checks), { cwd: SCRATCH });
  }

  it("renders a red gate: status lines, each red check's capped output and fix, the verdict", async () => {
    expect(await product("layout-red", REPORT_CASES)).toEqual({
      report: REPORT_RED,
      green: false,
      red: ["silent", "blank", "ansi", "forty", "forty-one", "many"],
    });
  });

  it("renders a green gate: only its status lines and the verdict", async () => {
    const green = REPORT_CASES.filter(({ code }) => code === 0);
    expect(await product("layout-green", green)).toEqual({
      report: "✔ green\n\ngate: GREEN",
      green: true,
      red: [],
    });
  });

  it("renders a --root run from outputs only the judged tree holds, the root resolved from the caller", async () => {
    // The outputs live only in the judged tree; the config only in the caller's directory.
    const judge = join(SCRATCH, "layout-root-judge");
    const tree = join(SCRATCH, "layout-root-tree");
    mkdirSync(judge);
    mkdirSync(tree);
    const checks = REPORT_CASES.map(({ id, code, output, fix }) => {
      writeFileSync(join(tree, `${id}.out`), output);
      return {
        id,
        run: `cat ${id}.out; exit ${String(code)}`,
        ...(fix === undefined ? {} : { fix }),
      };
    });
    writeFileSync(join(judge, "gate.json"), JSON.stringify({ schema: 1, checks }));
    expect(await runGate("gate.json", { cwd: judge, root: "../layout-root-tree" })).toEqual({
      report: REPORT_RED,
      green: false,
      red: ["silent", "blank", "ansi", "forty", "forty-one", "many"],
    });
  });

  it("renders a skipped (changed), a timed-out and an unrun (budget) check", async () => {
    const repo = makeRepo("layout-changed", { "a.md": "a\n" });
    const file = config("layout-budget", [
      { id: "green", run: "exit 0" },
      { id: "skipped", files: ["nothing/**"], run: "exit 1" },
      { id: "slow", run: "printf 'partial\\n'; sleep 30", fix: "own fix, replaced" },
      { id: "unrun", run: "exit 0", fix: "own fix, not shown" },
    ]);
    const result = await runGate(file, { cwd: repo, env: ENV, changed: true, budgetSeconds: 3 });
    expect(result.outOfBudget).toEqual(["slow", "unrun"]);
    expect({ report: result.report, green: result.green }).toEqual({
      report: [
        "✔ green\n– skipped (no changed files)\n✖ slow\n✖ unrun",
        `✖ slow\npartial\ntimed out after the gate's budget of 3 s\n${BUDGET_FIX}`,
        "✖ unrun\nnot run: the gate's budget of 3 s was spent",
        "gate: RED (slow, unrun)",
      ].join("\n\n"),
      green: false,
    });
  });

  it("durations: renders passing, skipped, red, timed-out and unrun checks with their seconds, with a fixed clock", async () => {
    const repo = makeRepo("durations-budget", { "a.md": "a\n" });
    const file = config("durations-budget", [
      { id: "green", run: "exit 0" },
      { id: "skipped", files: ["nothing/**"], run: "exit 1" },
      { id: "red", run: "printf 'red output\\n'; exit 1", fix: "fix red" },
      { id: "slow", run: "sleep 30" },
      { id: "unrun", run: "exit 0" },
    ]);
    // Read as each check starts and ends; never for a skipped or an unrun check, which show 0.0 s.
    const clock = clockOf(1000, 13340, 20000, 21000, 30000, 33049);
    const options = {
      cwd: repo,
      env: ENV,
      changed: true,
      budgetSeconds: 3,
      durations: true,
      clock,
    };
    expect(await runGate(file, options)).toEqual({
      report: [
        "✔ green (12.3 s)\n– skipped (no changed files) (0.0 s)\n✖ red (1.0 s)\n✖ slow (3.0 s)\n✖ unrun (0.0 s)",
        "✖ red\nred output\nfix: fix red",
        `✖ slow\ntimed out after the gate's budget of 3 s\n${BUDGET_FIX}`,
        "✖ unrun\nnot run: the gate's budget of 3 s was spent",
        "gate: RED (red, slow, unrun)",
      ].join("\n\n"),
      green: false,
      red: ["red", "slow", "unrun"],
    });
  });

  it("durations: keeps the selection of --root, --phase, --only and --changed", async () => {
    const repo = makeRepo("durations-root", { "a.md": "a\n" });
    writeFileSync(join(repo, "a.md"), "changed\n");
    const file = config("durations-root", [
      // `a.md` exists only in the judged tree, not in the caller's directory.
      { id: "tree", phase: "static", files: ["a.md"], run: "test -f a.md" },
      { id: "unchanged", phase: "static", files: ["nothing/**"], run: "exit 1" },
      { id: "exec", phase: "exec", run: "exit 1" },
      { id: "unlisted", phase: "static", run: "exit 1" },
    ]);
    const result = await runGate(file, {
      cwd: SCRATCH,
      root: repo,
      env: ENV,
      phase: "static",
      only: ["tree", "unchanged", "exec"],
      changed: true,
      durations: true,
      clock: clockOf(500, 800),
    });
    expect(result).toEqual({
      report: "✔ tree (0.3 s)\n– unchanged (no changed files) (0.0 s)\n\ngate: GREEN",
      green: true,
      red: [],
    });
  });

  it("refuses an unknown phase, naming the valid ones", () => {
    const file = config("layout-phase", [{ id: "a", phase: "static", run: "exit 0" }]);
    expect(gateRun(["--config", file, "--phase", "later"]).stderr).toBe(
      'unknown phase "later"; valid: static, exec\n',
    );
  });
});
