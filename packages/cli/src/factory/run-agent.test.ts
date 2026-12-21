import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  watch,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AUDIT_BRANCH, auditLine, parseAgentResult, parsePolicy } from "@aletha/core";
import type { AgentResult } from "@aletha/core";
import { afterEach, describe, expect, it } from "vitest";
import { initScratchGit, runCli } from "../testing/index.ts";
import { runAgent } from "./run-agent.ts";
import type { AgentRunRequest } from "./run-agent.ts";

const ROOT = resolve(import.meta.dirname, "../../../..");
const AGENT = join(ROOT, "fixtures/factory/agent/agent.mjs");
const BIN = join(ROOT, "packages/cli/src/bin.ts");
const SECRET = "test-secret-4c1f";
const POLICY = {
  schema: 1,
  board: { repo: "acme/shop" },
  branchPrefix: "bot/",
  wip: { maxInProgress: 1 },
  protectedPaths: [".aletha/gate.json", ".aletha/policy.json"],
  autoMerge: { enabled: false, mode: "native", method: "squash" },
};
/** Red on a file the stub commits in the mode `red`, and leaves uncommitted in `good`. */
const GATE = { schema: 1, checks: [{ id: "whole", run: "test ! -e broken.txt" }] };

const temps: string[] = [];
const pids: number[] = [];
afterEach(() => {
  for (const pid of pids.splice(0)) spawnSync("kill", ["-9", String(pid)]);
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function automationsFile(mode: string) {
  return {
    schema: 1,
    agent: {
      command: [process.execPath, AGENT, mode],
      timeoutMinutes: 7,
      env: ["AGENT_KEY", "STUB_PIDS"],
    },
    budget: { perRunTokens: 5000, perDayTokens: 50_000 },
    automations: { maps: { enabled: true } },
  };
}

interface Repository {
  readonly dir: string;
  readonly cwd: string;
  /** The temp folder of everything run in the repository. */
  readonly tmp: string;
  readonly env: NodeJS.ProcessEnv;
  readonly git: (...args: string[]) => string;
  /** Where the hanging stub names its processes. */
  readonly pidFile: string;
  readonly base: string;
}

/** A repository on `main` with a gate, a policy and the stub agent in `mode`; its own home and temp. */
function repository(mode: string): Repository {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-factory-run-")));
  temps.push(dir);
  const [cwd, home, tmp] = ["repo", "home", "tmp"].map((name) => join(dir, name)) as [
    string,
    string,
    string,
  ];
  for (const path of [join(cwd, ".aletha"), home, tmp]) mkdirSync(path, { recursive: true });
  const pidFile = join(dir, "pids");
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: home,
    TMPDIR: tmp,
    AGENT_KEY: "the agent's own key",
    STUB_PIDS: pidFile,
  };
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
  initScratchGit({ cwd, env, quiet: true, branch: "main" });
  for (const [name, value] of Object.entries({
    policy: POLICY,
    gate: GATE,
    automations: automationsFile(mode),
  })) {
    writeFileSync(join(cwd, `.aletha/${name}.json`), JSON.stringify(value));
  }
  git("config", "user.name", "t");
  git("config", "user.email", "t@example.invalid");
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  return { dir, cwd, tmp, env, git, pidFile, base: git("rev-parse", "HEAD") };
}

function requestOf(
  repo: Repository,
  mode: string,
  change: Partial<AgentRunRequest> = {},
): AgentRunRequest {
  return {
    automation: "maps",
    subject: "#12",
    run: "123.1",
    brief: "Update the map of the cart.\n",
    checkout: repo.cwd,
    base: repo.base,
    branch: "bot/12-maps-123-1",
    agent: automationsFile(mode).agent,
    limit: 5000,
    policy: parsePolicy(POLICY),
    env: repo.env,
    log: null,
    ...change,
  };
}

const worktrees = (repo: Repository) => repo.git("worktree", "list").split("\n").length;

/** Whether process `pid` still runs, and not as a zombie. */
function running(pid: number): boolean {
  const { stdout } = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" });
  return stdout.trim() !== "" && !stdout.trim().startsWith("Z");
}

/** The process ids and the worktree the hanging stub names once it runs. */
async function hanging({ dir, pidFile }: Repository) {
  const written = () => existsSync(pidFile) && readFileSync(pidFile, "utf8").endsWith("\n");
  if (!written()) {
    await new Promise<void>((done) => {
      const watcher = watch(dir, () => {
        if (!written()) return;
        watcher.close();
        done();
      });
    });
  }
  const [agent = "", child = "", tree = ""] = readFileSync(pidFile, "utf8").trim().split(" ");
  const ids = [Number(agent), Number(child)];
  pids.push(...ids);
  return { ids, tree };
}

describe("runAgent runs the agent", { timeout: 60_000 }, () => {
  it("with the brief on stdin and no token in its environment; branch and tokens are in the result", async () => {
    const repo = repository("good");
    const tokens = { GITHUB_TOKEN: SECRET, GH_TOKEN: SECRET, SENTRY_AUTH_TOKEN: SECRET };
    const log = join(repo.dir, "agent.log");
    const env = { ...repo.env, ...tokens };
    const result = await runAgent(requestOf(repo, "good", { env, log }));
    const branch = "bot/12-maps-123-1";
    const head = repo.git("rev-parse", branch);
    expect(result).toMatchObject({
      failure: null,
      gate: "green",
      branch,
      base: repo.base,
      commits: [head],
      tokens: 1200,
      reason: "the gate is green over 1 commit(s)",
    });
    expect(repo.git("show", `${branch}:brief.txt`)).toBe("Update the map of the cart.");
    const names = repo.git("show", `${branch}:env.txt`).split("\n");
    expect(names).toContain("AGENT_KEY");
    expect(names.filter((name) => /TOKEN|^GITHUB|^GH_/.test(name))).toEqual([]);
    expect(readFileSync(log, "utf8")).toContain("Done.");
    expect(repo.git("log", "-1", "--format=%an <%ae>", branch)).toBe(
      "aletha maps <factory@aletha.invalid>",
    );
    expect([worktrees(repo), readdirSync(repo.tmp)]).toEqual([1, []]);
  });
});

describe("runAgent fails the run", { timeout: 60_000 }, () => {
  it.each<[string, AgentResult["failure"], string]>([
    ["red", "gate-red", "the gate is red: whole"],
    ["protected", "protected-path", "changed .aletha/gate.json: .aletha/gate.json"],
    ["idle", "no-commit", "the agent committed nothing"],
    ["rewrite", "rewritten", "the branch does not continue its base commit"],
    ["checkout", "checkout-changed", "the checkout that judges the branch was changed"],
    ["fail", "exit-code", "the agent ended with 3"],
    ["greedy", "budget-spent", "1000000 tokens used, 5000 allowed"],
    ["unmeasured", "unmeasured", "no session file with token counts was found for the agent"],
  ])("%s, whatever the agent printed: %s", async (mode, failure, reason) => {
    const repo = repository(mode);
    const result = await runAgent(requestOf(repo, mode));
    expect(result).toMatchObject({ failure, reason });
    expect(result.gate).toBe(failure === "gate-red" ? "red" : "not-run");
    expect([worktrees(repo), readdirSync(repo.tmp)]).toEqual([1, []]);
    // A branch without a commit of the agent is no branch worth keeping.
    const branches = repo.git("branch", "--list", "bot/*");
    expect(branches === "").toBe(mode === "idle");
  });

  it("when the command does not exist, without counting a token", async () => {
    const repo = repository("good");
    const agent = { command: ["no-such-agent-5d1"], timeoutMinutes: 7 };
    const result = await runAgent(requestOf(repo, "good", { agent }));
    expect(result).toMatchObject({ failure: "not-started", tokens: 0, commits: [] });
    expect(result.reason).toContain("no-such-agent-5d1");
  });

  it.each<[string, AgentResult["failure"]]>([
    ["hang", "timeout"],
    ["greedy-hang", "budget-spent"],
  ])("a running agent is killed with its child: %s, %s", async (mode, failure) => {
    const repo = repository(mode);
    const started = hanging(repo);
    const timeUp = new AbortController();
    // The time limit ends once the agent runs; the polls come every 50 ms.
    const after = (ms: number) => (ms === 7 * 60_000 ? timeUp.signal : AbortSignal.timeout(50));
    if (mode === "hang") {
      void started.then(() => {
        timeUp.abort();
      });
    }
    const result = await runAgent(requestOf(repo, mode, { clock: { after } }));
    const { ids } = await started;
    expect(result.failure).toBe(failure);
    expect(ids.map(running)).toEqual([false, false]);
    expect([worktrees(repo), readdirSync(repo.tmp)]).toEqual([1, []]);
  });
});

/** `repo` with an audit log that admitted the run of `maps` on `#12` from the current commit. */
function admitted(repo: Repository, head = repo.base): void {
  const line = auditLine({
    schema: 1,
    at: new Date().toISOString(),
    run: "local",
    automation: "maps",
    action: "agent-run",
    subject: "#12",
    head,
    level: null,
    policy: "b".repeat(64),
    outcome: "intended",
    reason: "test",
  });
  const blob = execFileSync("git", ["hash-object", "-w", "--stdin"], {
    cwd: repo.cwd,
    input: line,
  });
  const path = `audit/${new Date().toISOString().slice(0, 7)}.jsonl`;
  const env = { ...repo.env, GIT_INDEX_FILE: join(repo.dir, "audit-index") };
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repo.cwd, env, encoding: "utf8" }).trim();
  git("update-index", "--add", "--cacheinfo", `100644,${blob.toString().trim()},${path}`);
  const commit = git("commit-tree", "-m", "audit", git("write-tree"));
  git("update-ref", `refs/remotes/origin/${AUDIT_BRANCH}`, commit);
}

const RUN = [
  "factory",
  "run",
  "maps",
  "--subject",
  "#12",
  "--brief",
  "../brief",
  "--result",
  "../result.json",
];

describe("aletha factory run", { timeout: 60_000 }, () => {
  it("ends its group and removes the worktree on a signal", async () => {
    const repo = repository("hang");
    admitted(repo);
    writeFileSync(join(repo.dir, "brief"), "hang\n");
    const started = hanging(repo);
    const cli = spawn(process.execPath, [BIN, ...RUN], {
      cwd: repo.cwd,
      env: repo.env,
      stdio: "ignore",
    });
    const ended = new Promise((done) => {
      cli.on("exit", (_code, signal) => {
        done(signal);
      });
    });
    const { ids, tree } = await started;
    expect([existsSync(tree), ids.map(running)]).toEqual([true, [true, true]]);
    cli.kill("SIGTERM");
    expect(await ended).toBe("SIGTERM");
    expect([existsSync(tree), ids.map(running)]).toEqual([false, [false, false]]);
    expect([worktrees(repo), readdirSync(repo.tmp)]).toEqual([1, []]);
    expect(existsSync(join(repo.dir, "result.json"))).toBe(false);
  });

  it("starts nothing without its record, with a token, or in a checkout that cannot judge", () => {
    const repo = repository("good");
    writeFileSync(join(repo.dir, "brief"), "x\n");
    const run = (env: NodeJS.ProcessEnv = {}) => {
      writeFileSync(join(repo.dir, "result.json"), "of an earlier run");
      const { status, stderr } = runCli(RUN, { cwd: repo.cwd, env: { ...repo.env, ...env } });
      expect(status).toBe(1);
      expect(existsSync(join(repo.dir, "result.json"))).toBe(false);
      return stderr;
    };
    expect(run()).toContain("fix: git fetch origin aletha/audit:refs/remotes/origin/aletha/audit");
    admitted(repo, "c".repeat(40));
    expect(run()).toContain("has no open `intended` line of maps #12 in run local");
    admitted(repo);
    const actions = { GITHUB_ACTIONS: "true", GITHUB_RUN_ID: "5", GITHUB_RUN_ATTEMPT: "1" };
    expect(run(actions)).toContain("in run 5.1");
    expect(run({ GH_TOKEN: SECRET })).toContain("GH_TOKEN is set");
    repo.git("config", "http.https://github.com/.extraheader", "AUTHORIZATION: basic x");
    expect(run()).toContain("persist-credentials: false");
    repo.git("config", "--unset", "http.https://github.com/.extraheader");
    writeFileSync(join(repo.cwd, ".aletha/gate.json"), JSON.stringify({ schema: 1, checks: [] }));
    expect(run()).toContain("the checkout has changed files");
    expect(repo.git("branch", "--list", "bot/*")).toBe("");
  });

  it("runs an admitted run and writes the result its settling reads", () => {
    const repo = repository("good");
    admitted(repo);
    writeFileSync(join(repo.dir, "brief"), "x\n");
    const { status, stdout, output } = runCli(RUN, { cwd: repo.cwd, env: repo.env });
    expect(status, output).toBe(0);
    expect(stdout).toMatch(
      /^passed: the gate is green over 1 commit\(s\) \(bot\/12-maps-local-\d{14}; 1200 tokens/,
    );
    const result = parseAgentResult(
      JSON.parse(readFileSync(join(repo.dir, "result.json"), "utf8")),
    );
    expect(result).toMatchObject({ run: "local", subject: "#12", failure: null, tokens: 1200 });
  });
});
