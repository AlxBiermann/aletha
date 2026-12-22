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
  await new Promise<void>((done) => {
    const check = () => {
      if (!written()) return;
      watcher.close();
      done();
    };
    const watcher = watch(dir, check);
    // Written before the watcher was there: no event tells of it.
    check();
  });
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
    ["replace", "protected-path", "changed .aletha/gate.json: .aletha/gate.json"],
    ["graft", "rewritten", "the branch does not continue its base commit"],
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

  it("and leaves no agent running when the runner itself fails", async () => {
    const repo = repository("hang");
    const started = hanging(repo);
    const broken = new Error("the clock broke");
    // The first poll fails once the agent runs: an exception no reading of the meter foresees.
    let agent: { ids: number[] } | null = null;
    void started.then((names) => {
      agent = names;
    });
    const now = () => {
      if (agent !== null) throw broken;
      return Date.now();
    };
    const after = (ms: number) =>
      ms === 7 * 60_000 ? new AbortController().signal : AbortSignal.timeout(50);
    await expect(runAgent(requestOf(repo, "hang", { clock: { after }, now }))).rejects.toBe(broken);
    const { ids } = await started;
    await expect.poll(() => ids.map(running)).toEqual([false, false]);
    expect([worktrees(repo), readdirSync(repo.tmp)]).toEqual([1, []]);
  });

  it("not for a loud agent, whose log is cut at 10 MiB", async () => {
    const repo = repository("loud");
    const log = join(repo.dir, "agent.log");
    expect(await runAgent(requestOf(repo, "loud", { log }))).toMatchObject({ failure: null });
    const text = readFileSync(log, "utf8");
    expect(text.length).toBeLessThan(10 * 1024 * 1024 + 100);
    expect(text.endsWith("[aletha: the rest of the output was dropped]\n")).toBe(true);
  });

  it("and keeps a branch of that name that was there before", async () => {
    const repo = repository("good");
    repo.git("branch", "bot/12-maps-123-1");
    await expect(runAgent(requestOf(repo, "good"))).rejects.toThrow("already exists");
    expect(repo.git("rev-parse", "bot/12-maps-123-1")).toBe(repo.base);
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

/** Makes the log of `repo` hold one open `intended` line of `maps` on `#12` per entry of `starts`. */
function admitted(repo: Repository, ...starts: { head?: string; at?: Date }[]): void {
  const lines = starts.map(({ head = repo.base, at = new Date() }) =>
    auditLine({
      schema: 1,
      at: at.toISOString(),
      run: "local",
      automation: "maps",
      action: "agent-run",
      subject: "#12",
      head,
      level: null,
      policy: "b".repeat(64),
      outcome: "intended",
      reason: "test",
    }),
  );
  const input = lines.join("");
  const blob = execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: repo.cwd, input });
  const env = { ...repo.env, GIT_INDEX_FILE: join(repo.dir, "audit-index") };
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repo.cwd, env, encoding: "utf8" }).trim();
  const path = `100644,${blob.toString().trim()},audit/2026-12.jsonl`;
  git("update-index", "--add", "--cacheinfo", path);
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
    admitted(repo, {});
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

  /** `factory run` in `repo`, refused: its reason. No result is left, not even an earlier one. */
  function refused(repo: Repository, env: NodeJS.ProcessEnv = {}, args = RUN): string {
    writeFileSync(join(repo.dir, "result.json"), "of an earlier run");
    const { status, stderr } = runCli(args, { cwd: repo.cwd, env: { ...repo.env, ...env } });
    expect(status).toBe(1);
    expect(repo.git("branch", "--list", "bot/*")).toBe("");
    if (args === RUN) expect(existsSync(join(repo.dir, "result.json"))).toBe(false);
    return stderr;
  }

  function ready(mode: string): Repository {
    const repo = repository(mode);
    writeFileSync(join(repo.dir, "brief"), "x\n");
    return repo;
  }

  it("starts nothing without its own record of this commit and, locally, of this day", () => {
    const repo = ready("good");
    expect(refused(repo)).toContain("fix: git fetch origin aletha/audit:refs/remotes/origin");
    admitted(repo, { head: "c".repeat(40) });
    expect(refused(repo)).toContain(
      "has no open `intended` line of today of maps #12 in run local",
    );
    admitted(repo, { at: new Date(Date.now() - 86_400_000) });
    expect(refused(repo)).toContain("has no open `intended` line of today");
    admitted(repo, {});
    const actions = { GITHUB_ACTIONS: "true", GITHUB_RUN_ID: "5", GITHUB_RUN_ATTEMPT: "1" };
    expect(refused(repo, actions)).toContain("in run 5.1");
  });

  it("starts one agent per admission, and is not blocked by a used or an older one", () => {
    const repo = ready("good");
    const first = new Date();
    const run = () => runCli(RUN, { cwd: repo.cwd, env: repo.env });
    admitted(repo, { head: "c".repeat(40) }, { at: first });
    expect(run().status).toBe(0);
    const again = run();
    expect(again.status).toBe(1);
    expect(again.stderr).toContain("every admission of this run already started an agent");
    // The first run was never settled; a second admission is a run of its own.
    repo.git(
      "branch",
      "-D",
      ...repo.git("branch", "--format=%(refname:short)", "--list", "bot/*").split("\n"),
    );
    admitted(repo, { at: first }, { at: new Date(first.getTime() + 1) });
    expect(run().status).toBe(0);
  });

  it.each([
    ["GITHUB_TOKEN"],
    ["GH_TOKEN"],
    ["GH_ENTERPRISE_TOKEN"],
    ["GITHUB_ENTERPRISE_TOKEN"],
    ["ACTIONS_ID_TOKEN_REQUEST_TOKEN"],
    ["SLACK_BOT_TOKEN"],
    ["SENTRY_AUTH_TOKEN"],
    ["LINEAR_API_KEY"],
  ])("starts nothing with %s in its environment, and prints no value", (name) => {
    const repo = ready("good");
    admitted(repo, {});
    const said = refused(repo, { [name]: SECRET });
    expect(said).toContain(`${name} is set; a job that runs an agent holds no token`);
    expect(said).not.toContain(SECRET);
  });

  it.each([
    ["http.https://github.com/.extraheader", `AUTHORIZATION: basic ${SECRET}`, "http.extraheader"],
    ["core.sshCommand", `ssh -i /tmp/${SECRET}`, "core.sshCommand"],
    ["remote.origin.url", `https://x-access-token:${SECRET}@github.com/a/b`, "a remote URL"],
    ["remote.origin.pushurl", `https://${SECRET}@github.com/a/b`, "a remote URL"],
    [`url.https://${SECRET}@github.com/.insteadOf`, "https://github.com/", "url.insteadOf"],
    ["credential.helper", `!echo password=${SECRET}`, "credential.helper"],
  ])("starts nothing with a credential in the git config: %s", (key, value, kind) => {
    const repo = ready("good");
    admitted(repo, {});
    repo.git("config", key, value);
    const said = refused(repo);
    expect(said).toContain(`the git config holds credentials: ${kind}\n`);
    expect(said).not.toContain(SECRET);
  });

  it("starts nothing in a checkout that cannot judge, or that it cannot report from", () => {
    const repo = ready("good");
    admitted(repo, {});
    // A remote with a user but no password is how SSH names GitHub, not a credential.
    repo.git("config", "remote.origin.url", "ssh://git@github.com/a/b");
    const swap = (from: string, to: string) => RUN.map((arg) => (arg === from ? to : arg));
    const nowhere = "cannot write --result or --log";
    expect(refused(repo, {}, swap("../result.json", "../none/result.json"))).toContain(nowhere);
    expect(refused(repo, {}, [...RUN, "--log", "../none/agent.log"])).toContain(nowhere);
    expect(refused(repo, {}, swap("../result.json", "../brief"))).toContain("different files");
    expect(readFileSync(join(repo.dir, "brief"), "utf8")).toBe("x\n");
    writeFileSync(join(repo.cwd, ".aletha/gate.json"), JSON.stringify({ schema: 1, checks: [] }));
    expect(refused(repo)).toContain("the checkout has changed files");
    repo.git("checkout", "--", ".aletha/gate.json");
    // Git cannot create the claim: that is not an admission somebody used.
    repo.git("update-ref", "refs/aletha", "HEAD");
    const unclaimed = refused(repo);
    expect(unclaimed).toContain("factory run: cannot claim the admission: ");
    expect(unclaimed).toContain("refs/aletha");
    repo.git("update-ref", "-d", "refs/aletha");
    // None of the refusals used the admission up.
    expect(runCli(RUN, { cwd: repo.cwd, env: repo.env }).status).toBe(0);
  });

  it("runs an admitted run and writes the result its settling reads", () => {
    const repo = ready("good");
    admitted(repo, {});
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
