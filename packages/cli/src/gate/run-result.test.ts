import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseGateResult } from "@aletha/core";
import type { GateResult } from "@aletha/core";
import { afterAll, describe, expect, it } from "vitest";
import { initScratchGit, runCli } from "../testing/index.ts";
import { GateRefusal, runGate } from "./index.ts";

const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), "aletha-gate-result-")));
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

const GREEN = "exit 0";
const RED = "echo P1: stale; exit 1";

/** `format` in no group, `lint` and `ratchet` in guardrails, `proofs` (red) in evidence. */
const GROUPS = [
  { id: "format", phase: "static", run: GREEN },
  { id: "lint", phase: "static", group: "guardrails", run: GREEN },
  { id: "ratchet", phase: "static", group: "guardrails", run: GREEN },
  { id: "proofs", phase: "static", group: "evidence", run: RED, fix: "run the proofs again" },
];

/** A fresh directory under the scratch directory, with `gate.json` listing `checks`. */
function fresh(name: string, checks: unknown[] = GROUPS, extra: object = {}): string {
  const dir = join(SCRATCH, name);
  mkdirSync(dir);
  writeFileSync(join(dir, "gate.json"), JSON.stringify({ schema: 1, ...extra, checks }));
  return dir;
}

function git(dir: string, ...args: string[]): string {
  const result = spawnSync("git", args, { cwd: dir, env: ENV, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

/** Makes `dir` a git repo with everything committed; returns the commit. */
function commitAll(dir: string): string {
  initScratchGit({ cwd: dir, env: ENV, quiet: true, branch: "main" });
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  return git(dir, "rev-parse", "HEAD");
}

/** The results file at `path`, through the reader's parser: what a writer wrote, a reader accepts. */
function resultsAt(path: string): GateResult {
  return parseGateResult(JSON.parse(readFileSync(path, "utf8")));
}

function conclusions(result: GateResult): string[] {
  return result.groups.map((group) => `${group.name}=${group.conclusion}`);
}

async function refusalOf(dir: string, options: Parameters<typeof runGate>[1]): Promise<string> {
  try {
    await runGate("gate.json", { cwd: dir, env: ENV, ...options });
  } catch (error) {
    if (error instanceof GateRefusal) return error.message;
    throw error;
  }
  throw new Error("expected runGate to refuse");
}

/** Runs `aletha gate run <args>` in `cwd`. */
function gateRun(args: string[], cwd: string) {
  const result = runCli(["gate", "run", ...args], { cwd, env: ENV });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe("runGate with results", () => {
  it("writes the file also when the gate is red: each check, its group, the red check's lines", async () => {
    const dir = fresh("red");
    const { green, report } = await runGate("gate.json", {
      cwd: dir,
      env: ENV,
      results: "result.json",
    });
    expect(green).toBe(false);
    const text = readFileSync(join(dir, "result.json"), "utf8");
    const result = resultsAt(join(dir, "result.json"));
    expect(text).toBe(`${JSON.stringify(result, null, 2)}\n`);
    expect(result.green).toBe(false);
    expect(result.checks.map(({ id, status, group }) => [id, status, group])).toEqual([
      ["format", "pass", undefined],
      ["lint", "pass", "guardrails"],
      ["ratchet", "pass", "guardrails"],
      ["proofs", "fail", "evidence"],
    ]);
    const lines = ["P1: stale", "fix: run the proofs again"];
    expect(result.checks[3]).toMatchObject({ lines });
    // The lines are the report's own, under `✖ proofs`.
    expect(report).toContain(["", "✖ proofs", ...lines, ""].join("\n"));
    expect(conclusions(result)).toEqual([
      "aletha/guardrails=success",
      "aletha/evidence=failure",
      "aletha/feature-map=neutral",
    ]);
    // Atomic: nothing but the config and the result is left beside it.
    expect(readdirSync(dir).sort()).toEqual(["gate.json", "result.json"]);
  });

  it("records the config as given and the sha256 of its bytes", async () => {
    const dir = fresh("config");
    await runGate("./gate.json", { cwd: dir, env: ENV, results: "result.json" });
    const sha256 = createHash("sha256")
      .update(readFileSync(join(dir, "gate.json")))
      .digest("hex");
    expect(resultsAt(join(dir, "result.json")).config).toEqual({ path: "./gate.json", sha256 });
  });

  it("measures seconds with the run's clock, to the millisecond", async () => {
    const dir = fresh("seconds", [
      { id: "lint", phase: "static", group: "guardrails", run: GREEN },
    ]);
    const readings = [1000, 2234.5678];
    await runGate("gate.json", {
      cwd: dir,
      env: ENV,
      results: "result.json",
      clock: () => readings.shift() ?? Number.NaN,
    });
    expect(resultsAt(join(dir, "result.json")).checks).toEqual([
      { id: "lint", status: "pass", seconds: 1.235, group: "guardrails" },
    ]);
  });

  it("--only: a check the run did not select is missing and makes its group red; the gate stays green", async () => {
    const dir = fresh("only");
    const run = await runGate("gate.json", {
      cwd: dir,
      env: ENV,
      only: ["lint"],
      results: "result.json",
    });
    expect(run.green).toBe(true);
    const result = resultsAt(join(dir, "result.json"));
    expect(result.green).toBe(true);
    expect(result.checks.map((check) => check.id)).toEqual(["lint"]);
    expect(result.groups.map(({ conclusion, missing }) => [conclusion, missing])).toEqual([
      ["failure", ["ratchet"]],
      ["failure", ["proofs"]],
      ["neutral", []],
    ]);
  });

  it("--phase: a group whose checks are all in the phase is judged in full", async () => {
    const checks = [
      { id: "lint", phase: "static", group: "guardrails", run: GREEN },
      { id: "test", run: GREEN },
    ];
    const dir = fresh("phase", checks);
    await runGate("gate.json", { cwd: dir, env: ENV, phase: "static", results: "result.json" });
    const result = resultsAt(join(dir, "result.json"));
    expect(result.checks.map((check) => check.id)).toEqual(["lint"]);
    expect(conclusions(result)[0]).toBe("aletha/guardrails=success");
  });

  it("--phase: a grouped check the phase leaves out is missing and makes its group red", async () => {
    const checks = [
      { id: "lint", phase: "static", group: "guardrails", run: GREEN },
      { id: "test", run: GREEN },
    ];
    const dir = fresh("phase-out", checks);
    const run = await runGate("gate.json", {
      cwd: dir,
      env: ENV,
      phase: "exec",
      results: "result.json",
    });
    expect(run.green).toBe(true);
    const result = resultsAt(join(dir, "result.json"));
    expect(result.checks.map((check) => check.id)).toEqual(["test"]);
    expect(result.groups[0]).toEqual({
      group: "guardrails",
      name: "aletha/guardrails",
      conclusion: "failure",
      checks: ["lint"],
      missing: ["lint"],
    });
  });

  it("--changed: a check skipped for no changed files makes its group red; the gate stays green", async () => {
    const dir = fresh("changed", [
      { id: "lint", phase: "static", group: "guardrails", run: GREEN, files: ["**/*.ts"] },
      { id: "maps", phase: "static", group: "feature-map", run: GREEN },
    ]);
    commitAll(dir);
    git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
    const run = await runGate("gate.json", {
      cwd: dir,
      env: ENV,
      changed: true,
      results: join(SCRATCH, "changed-result.json"),
    });
    expect(run.green).toBe(true);
    const result = resultsAt(join(SCRATCH, "changed-result.json"));
    expect(result.checks[0]).toEqual({
      id: "lint",
      status: "skip",
      seconds: 0,
      group: "guardrails",
      reason: "no changed files",
    });
    expect(conclusions(result)).toEqual([
      "aletha/guardrails=failure",
      "aletha/evidence=neutral",
      "aletha/feature-map=success",
    ]);
  });

  it("budget: a check the budget left unrun is red in its group, with the runner's reason", async () => {
    const dir = fresh(
      "budget",
      [
        { id: "slow", phase: "static", run: "sleep 30" },
        { id: "lint", phase: "static", group: "guardrails", run: GREEN },
      ],
      { budgetSeconds: 1 },
    );
    const run = await runGate("gate.json", { cwd: dir, env: ENV, results: "result.json" });
    expect(run.green).toBe(false);
    const result = resultsAt(join(dir, "result.json"));
    expect(result.checks[1]).toEqual({
      id: "lint",
      status: "fail",
      seconds: 0,
      group: "guardrails",
      lines: ["not run: the gate's budget of 1 s was spent"],
    });
    expect(result.groups[0]).toMatchObject({ conclusion: "failure", missing: [] });
  });

  it("names the judged commit: HEAD of the tree, null outside a repository", async () => {
    const dir = fresh("head");
    await runGate("gate.json", { cwd: dir, env: ENV, results: "result.json" });
    expect(resultsAt(join(dir, "result.json")).head).toBeNull();
    const head = commitAll(dir);
    await runGate("gate.json", { cwd: dir, env: ENV, results: "result.json" });
    expect(resultsAt(join(dir, "result.json")).head).toBe(head);
  });

  it("--root: the commit is the judged tree's, the file lands in the caller's directory", async () => {
    const judge = fresh("root-judge");
    const judgeHead = commitAll(judge);
    const tree = join(judge, "pr");
    mkdirSync(tree);
    writeFileSync(join(tree, "file.txt"), "judged\n");
    const options = { cwd: judge, env: ENV, root: "pr", results: "result.json" };
    // `pr/` lies below the caller's repository and is none itself: its commit is not the caller's.
    await runGate("gate.json", options);
    expect(resultsAt(join(judge, "result.json")).head).toBeNull();
    const treeHead = commitAll(tree);
    expect(treeHead).not.toBe(judgeHead);
    await runGate("gate.json", options);
    expect(resultsAt(join(judge, "result.json")).head).toBe(treeHead);
    expect(existsSync(join(tree, "result.json"))).toBe(false);
    // A caller's GIT_DIR (a git hook) does not turn the judged commit into the caller's.
    await runGate("gate.json", { ...options, env: { ...ENV, GIT_DIR: join(judge, ".git") } });
    expect(resultsAt(join(judge, "result.json")).head).toBe(treeHead);
  });

  it("names the commit the run started on, also when a check commits", async () => {
    const dir = fresh("head-moves", [{ id: "commits", run: "git commit -q --allow-empty -m x" }]);
    const before = commitAll(dir);
    const run = await runGate("gate.json", { cwd: dir, env: ENV, results: "result.json" });
    expect(run.green).toBe(true);
    expect(git(dir, "rev-parse", "HEAD")).not.toBe(before);
    expect(resultsAt(join(dir, "result.json")).head).toBe(before);
  });

  it("replaces a link a check left at the name by rename and never writes through it", async () => {
    const dir = fresh("link", [{ id: "plants", run: "ln -s victim.txt result.json" }]);
    writeFileSync(join(dir, "victim.txt"), "untouched\n");
    await runGate("gate.json", { cwd: dir, env: ENV, results: "result.json" });
    expect(readFileSync(join(dir, "victim.txt"), "utf8")).toBe("untouched\n");
    expect(lstatSync(join(dir, "result.json")).isFile()).toBe(true);
    expect(resultsAt(join(dir, "result.json")).green).toBe(true);
    expect(readdirSync(dir).sort()).toEqual(["gate.json", "result.json", "victim.txt"]);
  });

  it("refuses when the file cannot be written after the checks, and leaves no temporary file", async () => {
    const dir = fresh("unwritable", [{ id: "plants", run: "mkdir result.json" }]);
    expect(await refusalOf(dir, { results: "result.json" })).toMatch(
      /^gate: --results result\.json: cannot be written \(\w+\)$/,
    );
    expect(readdirSync(dir).sort()).toEqual(["gate.json", "result.json"]);
    expect(readdirSync(join(dir, "result.json"))).toEqual([]);
  });

  it("refuses the gate config as the results file, under any spelling, and keeps the config", async () => {
    const dir = fresh("config-as-results");
    symlinkSync("gate.json", join(dir, "link.json"));
    linkSync(join(dir, "gate.json"), join(dir, "hard.json"));
    for (const results of ["./gate.json", "link.json", "hard.json"]) {
      expect(await refusalOf(dir, { results })).toBe(
        `gate: --results ${results}: is the gate config; name another file`,
      );
    }
    expect(readdirSync(dir).sort()).toEqual(["gate.json", "hard.json", "link.json"]);
  });

  it("a missing directory is refused before a check runs", async () => {
    const dir = fresh("no-directory", [{ id: "marker", run: "echo ran > ran.txt" }]);
    expect(await refusalOf(dir, { results: "out/result.json" })).toBe(
      "gate: --results out/result.json: its directory does not exist",
    );
    expect(existsSync(join(dir, "ran.txt"))).toBe(false);
  });

  it("refuses an empty name and a directory in the file's place, before a check runs", async () => {
    const dir = fresh("no-file", [{ id: "marker", run: "echo ran > ran.txt" }]);
    mkdirSync(join(dir, "taken"));
    expect(await refusalOf(dir, { results: "" })).toBe("gate: --results needs a file");
    expect(await refusalOf(dir, { results: "taken" })).toMatch(
      /^gate: --results taken: cannot be replaced \(\w+\)$/,
    );
    expect(existsSync(join(dir, "ran.txt"))).toBe(false);
    expect(readdirSync(join(dir, "taken"))).toEqual([]);
  });

  it.each([
    ["an invalid config", [], {}],
    ["an unknown --only id", GROUPS, { only: ["nope"] }],
    ["--fix with --root", GROUPS, { fix: true, root: "." }],
    ["a --root that is no directory", GROUPS, { root: "nowhere" }],
  ])(
    "a run refused for %s leaves no file, also not an older one",
    async (label, checks, options) => {
      const dir = fresh(`refused-${label.replaceAll(/[^a-z]/g, "")}`, checks);
      writeFileSync(join(dir, "result.json"), "stale\n");
      await refusalOf(dir, { ...options, results: "result.json" });
      expect(existsSync(join(dir, "result.json"))).toBe(false);
    },
  );

  it("without results nothing is written and report and verdict are the same", async () => {
    const dir = fresh("without");
    const plain = await runGate("gate.json", { cwd: dir, env: ENV });
    expect(readdirSync(dir)).toEqual(["gate.json"]);
    const withResults = await runGate("gate.json", { cwd: dir, env: ENV, results: "result.json" });
    expect(withResults).toEqual(plain);
  });
});

describe("runGate red checks", () => {
  it("names the checks that failed, in file order", async () => {
    const dir = fresh("red-order", [
      { id: "zeta", phase: "static", run: RED },
      { id: "alpha", phase: "static", run: GREEN },
      { id: "beta", phase: "static", run: "exit 3" },
      { id: "gamma", phase: "static", run: GREEN },
    ]);
    const { green, red } = await runGate("gate.json", { cwd: dir, env: ENV });
    expect({ green, red }).toEqual({ green: false, red: ["zeta", "beta"] });
  });

  it("names none on a green run", async () => {
    const dir = fresh("red-none", [{ id: "format", phase: "static", run: GREEN }]);
    expect((await runGate("gate.json", { cwd: dir, env: ENV })).red).toEqual([]);
  });
});

describe("aletha gate run --results", () => {
  it("prints the same report with the same exit code, and writes the file", () => {
    const dir = fresh("cli");
    const plain = gateRun(["--config", "gate.json"], dir);
    expect(plain.code).toBe(1);
    expect(readdirSync(dir)).toEqual(["gate.json"]);
    const withResults = gateRun(["--config", "gate.json", "--results", "result.json"], dir);
    expect(withResults).toEqual(plain);
    expect(resultsAt(join(dir, "result.json")).green).toBe(false);
    const green = gateRun(["--config", "gate.json", "--only", "lint", "--results", "r.json"], dir);
    expect(green).toEqual({ code: 0, stdout: "✔ lint\n\ngate: GREEN\n", stderr: "" });
    expect(resultsAt(join(dir, "r.json")).green).toBe(true);
  });

  it("a refused run prints only the refusal and leaves no file", () => {
    const dir = fresh("cli-refused");
    writeFileSync(join(dir, "result.json"), "stale\n");
    const refused = gateRun(["--config", "none.json", "--results", "result.json"], dir);
    expect(refused).toEqual({
      code: 1,
      stdout: "",
      stderr: "gate: no config at none.json; create it or pass --config\n",
    });
    expect(existsSync(join(dir, "result.json"))).toBe(false);
  });

  it.each([
    ["an unknown --phase", ["--phase", "bogus"], 'unknown phase "bogus"; valid: static, exec\n'],
    [
      "a bad --budget",
      ["--budget", "0"],
      'gate: --budget must be a whole number of seconds, at least 1, not "0"\n',
    ],
  ])("a run refused for %s leaves no file, also not an older one", (label, flags, stderr) => {
    const dir = fresh(`cli-${label.replaceAll(/[^a-z]/g, "")}`);
    writeFileSync(join(dir, "result.json"), "stale\n");
    const refused = gateRun(["--config", "gate.json", ...flags, "--results", "result.json"], dir);
    expect(refused).toEqual({ code: 1, stdout: "", stderr });
    expect(existsSync(join(dir, "result.json"))).toBe(false);
  });
});
