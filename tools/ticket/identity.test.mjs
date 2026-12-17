import { execFile, execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { initScratchGit } from "../../fixtures/git/scratch.ts";
import { sessionEnv } from "../identity/agent-session.mjs";
import { tokenSource } from "../identity/app-token.mjs";
import { TOKEN_MARGIN_MS, appActor, tokenOptions } from "./actor.mjs";
import {
  MergeRefusal,
  ambientGhJson,
  gh,
  ghJson,
  ghRead,
  ghOk,
  git,
  mergePr,
  useActor,
} from "./github.mjs";
import {
  appGitEnv,
  authHeader,
  botCommitEnv,
  ghDenied,
  ghPermission,
  gitDenied,
  identityLines,
  selectIdentity,
} from "./identity.mjs";
import { mergeCallFlags } from "./plan.mjs";
import { MERGE_TIMEOUT_MS } from "./wait.mjs";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
// Not a GitHub token format: gate:secrets must find nothing here.
const TOKEN = "app-installation-token-for-tests";
const BASIC = Buffer.from(`x-access-token:${TOKEN}`).toString("base64");
const APP = { identity: { agent: "app" } };
const NO_CONFIG = "/nonexistent/agent-app.json";

const tempDirs = [];
function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "aletha-identity-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  useActor(() => null);
  vi.unstubAllEnvs();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function select(policy, env = {}, command = "ship", exists = true) {
  return selectIdentity({ policy, env, command, configExists: () => exists });
}

describe("selectIdentity", () => {
  it("acts as the shared login under policy shared, and when the key is absent", () => {
    expect(select({ identity: { agent: "shared" } })).toEqual({
      kind: "shared",
      reason: 'identity.agent is "shared" in .aletha/policy.json',
    });
    expect(select({})).toEqual({
      kind: "shared",
      reason: 'identity.agent is not set in .aletha/policy.json (default "shared")',
    });
  });

  it("acts as the App under policy app with a config, for every command but coverage", () => {
    for (const command of ["lint", "new", "next", "start", "ship", "block"]) {
      expect(select(APP, { ALETHA_APP_CONFIG: "/cfg/app.json" }, command)).toEqual({
        kind: "app",
        reason: 'identity.agent is "app" in .aletha/policy.json',
        configPath: "/cfg/app.json",
      });
    }
  });

  it("refuses app without a config, naming the path and both ways on", () => {
    const run = () => select(APP, { ALETHA_APP_CONFIG: NO_CONFIG }, "start", false);
    expect(run).toThrow(`identity.agent is "app", but there is no App config at ${NO_CONFIG}`);
    try {
      run();
    } catch (error) {
      expect(error.next).toContain("owner checklist step 3 on #29");
      expect(error.next).toContain("ALETHA_IDENTITY=shared");
    }
  });

  it("lets ALETHA_IDENTITY=shared override app for one invocation, with its reason", () => {
    expect(select(APP, { ALETHA_IDENTITY: "shared" }, "ship", false)).toEqual({
      kind: "shared",
      reason: 'ALETHA_IDENTITY=shared overrides identity.agent "app"',
    });
  });

  it("refuses any other ALETHA_IDENTITY value, under either policy", () => {
    for (const policy of [APP, { identity: { agent: "shared" } }, {}]) {
      for (const value of ["bot", "app", "", "Shared"]) {
        expect(() => select(policy, { ALETHA_IDENTITY: value })).toThrow(
          `ALETHA_IDENTITY=${JSON.stringify(value)} is not a valid override; only "shared" is`,
        );
      }
    }
  });

  it("refuses an identity.agent it does not know instead of falling back to the shared login", () => {
    for (const agent of ["App", "bot", ""]) {
      expect(() => select({ identity: { agent } })).toThrow(
        `identity.agent is ${JSON.stringify(agent)}; only "shared" and "app" are known`,
      );
    }
  });

  it("keeps coverage on the ambient credentials under app, also without a config", () => {
    expect(select(APP, { ALETHA_APP_CONFIG: NO_CONFIG }, "coverage", false)).toEqual({
      kind: "shared",
      reason: "coverage is read-only and keeps the ambient credentials (the workflow token in CI)",
    });
  });

  it("names what start and ship act as", () => {
    const shared = { kind: "shared", reason: "why" };
    expect(identityLines("ship", shared)).toEqual(["ship: acting as the shared login (why)"]);
    const app = { kind: "app", login: "probe-app[bot]", appId: 42 };
    expect(identityLines("start", app)).toEqual([
      "start: acting as probe-app[bot] (GitHub App 42)",
      "start: the project board is read and written with the ambient gh login (an App cannot use a user-owned Project; #127)",
    ]);
  });
});

// A stub `gh` and `git` that log each call to calls.jsonl: gh its argv and the token-bearing
// variables, git its argv and its git, `GH_CONFIG_DIR` and `ALETHA_*` variables.
const STUB_GH = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const env = process.env;
fs.appendFileSync(path.join(__dirname, "calls.jsonl"), JSON.stringify({ tool: "gh", args,
  GH_TOKEN: env.GH_TOKEN ?? null, GITHUB_TOKEN: env.GITHUB_TOKEN ?? null,
  GH_PROMPT_DISABLED: env.GH_PROMPT_DISABLED ?? null }) + "\\n");
if (args[0] === "pr" && args[1] === "create") {
  process.stderr.write("HTTP 403: Resource not accessible by integration (https://api.github.com/graphql)\\n");
  process.exit(1);
}
if (args[0] === "pr" && args[1] === "merge" && env.STUB_MERGE_REFUSAL) {
  process.stderr.write(env.STUB_MERGE_REFUSAL + "\\n");
  process.exit(1);
}
if (args[0] === "api" && args[1].startsWith("users/")) {
  const login = decodeURIComponent(args[1].slice(6));
  process.stdout.write(JSON.stringify(login.startsWith("no-id") ? { login } : { id: 4242, login }));
  process.exit(0);
}
process.stdout.write(JSON.stringify({ ok: true }) + "\\n");
`;

const STUB_GIT = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
if (args[0] === "remote") {
  const push = args.includes("--push") ? process.env.STUB_PUSH_URLS : undefined;
  process.stdout.write((push ?? process.env.STUB_ORIGIN ?? "https://github.com/o/r.git") + "\\n");
  process.exit(0);
}
if (args[0] === "config") {
  // --get-urlmatch http.extraheader: the App's own last header entry, as real git would answer.
  const n = Number(process.env.GIT_CONFIG_COUNT ?? 0) - 1;
  process.stdout.write((process.env["GIT_CONFIG_VALUE_" + n] ?? "") + "\\n");
  process.exit(0);
}
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(GIT_|GH_CONFIG_DIR$|ALETHA_)/.test(k)));
fs.appendFileSync(path.join(__dirname, "calls.jsonl"), JSON.stringify({ tool: "git", args, env }) + "\\n");
if (args[0] === "push" && process.env.STUB_DENY === "1") {
  process.stderr.write("remote: Permission to o/r.git denied to probe-app[bot].\\n");
  process.stderr.write("fatal: unable to access 'https://github.com/o/r.git/': The requested URL returned error: 403\\n");
  process.exit(128);
}
`;

/** A bin dir with the stubs first on PATH (for the actor and for ambient calls). */
function stubs() {
  const bin = tempDir();
  for (const [name, text] of [
    ["gh", STUB_GH],
    ["git", STUB_GIT],
  ]) {
    writeFileSync(join(bin, name), text);
    chmodSync(join(bin, name), 0o755);
  }
  const path = `${bin}${delimiter}${process.env.PATH}`;
  vi.stubEnv("PATH", path);
  vi.stubEnv("GH_TOKEN", "ambient-owner-token");
  vi.stubEnv("GITHUB_TOKEN", "ambient-workflow-token");
  const calls = () => {
    try {
      return readFileSync(join(bin, "calls.jsonl"), "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l));
    } catch {
      return [];
    }
  };
  return { bin, calls };
}

/**
 * What an agent session (`tools/identity/agent-session.mjs`) adds that would change what the actor
 * builds: git config entries, the bot as author and committer, git's prompt settings and the
 * session's markers (#147).
 */
const SESSION_VAR =
  /^(GIT_CONFIG_(COUNT|PARAMETERS|KEY_\d+|VALUE_\d+)|GIT_(AUTHOR|COMMITTER)_(NAME|EMAIL|DATE)|GIT_TERMINAL_PROMPT|GIT_ASKPASS|GH_CONFIG_DIR|ALETHA_(AGENT_SESSION|REAL_GH|APP_CONFIG))$/;

/** `env` without an agent session's variables: the stub App's environment is explicit, not ambient. */
function withoutSession(env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !SESSION_VAR.test(name)));
}

/**
 * Acts as a stub App: `tokens` answers like `appTokenSource`, or throws `mintError`. Its children
 * start from this process's environment as stubbed so far, without an agent session's variables.
 */
function actAsStubApp({ mintError = null, slug = "probe-app" } = {}) {
  const tokens = () => {
    if (mintError !== null) throw new Error(mintError);
    return { token: TOKEN, slug, appId: 42, expiresAt: Date.now() + 3_600_000 };
  };
  const env = withoutSession(process.env);
  useActor(() => appActor({ configPath: "/cfg/app.json", tokens, env }));
}

describe("App calls", () => {
  it("runs gh with the App token as GH_TOKEN and no other token; tracker calls stay ambient", () => {
    const { calls } = stubs();
    actAsStubApp();
    expect(ghJson(["issue", "view", "1", "-R", "o/r", "--json", "title"])).toEqual({ ok: true });
    expect(ambientGhJson(["api", "graphql", "-f", "query=q"])).toEqual({ ok: true });
    expect(calls()).toEqual([
      {
        tool: "gh",
        args: ["issue", "view", "1", "-R", "o/r", "--json", "title"],
        GH_TOKEN: TOKEN,
        GITHUB_TOKEN: null,
        GH_PROMPT_DISABLED: "1",
      },
      {
        tool: "gh",
        args: ["api", "graphql", "-f", "query=q"],
        GH_TOKEN: "ambient-owner-token",
        GITHUB_TOKEN: "ambient-workflow-token",
        GH_PROMPT_DISABLED: "1",
      },
    ]);
  });

  it("refuses a 403 naming the call and the App permission, and never retries", () => {
    const { calls } = stubs();
    actAsStubApp();
    const create = () => ghOk(["pr", "create", "-R", "o/r", "--title", "t"]);
    expect(create).toThrow(
      "gh pr create as probe-app[bot] was refused by GitHub (the App needs Pull requests: Read and write)",
    );
    expect(calls().map((call) => call.args[1])).toEqual(["create"]);
    expect(calls()[0].GH_TOKEN).toBe(TOKEN);
  });

  it("refuses when no token can be minted, before any gh call", () => {
    const { calls } = stubs();
    actAsStubApp({ mintError: "POST /app/installations/1/access_tokens: HTTP 401" });
    expect(() => gh(["pr", "view", "1"])).toThrow(
      "gh pr view must act as the GitHub App, but no installation token could be minted: POST /app/installations/1/access_tokens: HTTP 401",
    );
    expect(calls()).toEqual([]);
  });

  it("token refresh in a wait: a mint without an answer (network, 5xx, no worker answer) is a failed read", () => {
    const { calls } = stubs();
    for (const cause of [
      "POST /app/installations/1/access_tokens: request failed (ECONNRESET)",
      "GET /repos/o/r/installation: request failed (TimeoutError)",
      "POST /app/installations/1/access_tokens: HTTP 502: Bad Gateway",
      "no answer within 100 s",
    ]) {
      actAsStubApp({ mintError: cause });
      const message = `gh pr view must act as the GitHub App, but no installation token could be minted: ${cause}`;
      expect(ghRead(["pr", "view", "1"])).toEqual({
        code: 1,
        stdout: "",
        stderr: message,
        out: message,
      });
      // Outside a wait the same mint is a refusal, as before #220.
      expect(() => gh(["pr", "view", "1"])).toThrow(message);
    }
    expect(calls()).toEqual([]);
  });

  it("token refresh in a wait: a mint GitHub refused (401, 403, no installation) stays a refusal", () => {
    const { calls } = stubs();
    for (const cause of [
      "POST /app/installations/1/access_tokens: HTTP 401: Bad credentials",
      "POST /app/installations/1/access_tokens: HTTP 403",
      "GET /repos/o/r/installation: HTTP 404: Not Found",
      "no App config at /cfg/app.json; see docs/architecture/agent-identity.md",
    ]) {
      actAsStubApp({ mintError: cause });
      expect(() => ghRead(["pr", "view", "1"])).toThrow(
        `gh pr view must act as the GitHub App, but no installation token could be minted: ${cause}`,
      );
    }
    expect(calls()).toEqual([]);
  });

  it("refuses through the real token source (worker and app-token.mjs) when the config is gone", () => {
    const { calls } = stubs();
    useActor(() => appActor({ configPath: NO_CONFIG }));
    expect(() => ghOk(["issue", "view", "1"])).toThrow(
      `gh issue view must act as the GitHub App, but no installation token could be minted: no App config at ${NO_CONFIG}`,
    );
    expect(calls()).toEqual([]);
  });

  it("names the permission of every gh call the ticket tools make", () => {
    expect(ghPermission(["pr", "checks", "1", "--watch"])).toBe(
      "Checks: Read, Commit statuses: Read",
    );
    expect(ghPermission(["run", "view", "9", "--log-failed"])).toBe("Actions: Read");
    expect(ghPermission(["issue", "comment", "1"])).toBe("Issues: Read and write");
    expect(ghPermission(["api", "repos/o/r/rules/branches/main?per_page=100"])).toMatch(
      /^Metadata: Read/,
    );
    expect(ghPermission(["api", "repos/o/r/commits/abc/check-runs?check_name=x"])).toBe(
      "Checks: Read",
    );
  });

  it("authors the tools' own commits as the bot user", () => {
    const { calls } = stubs();
    actAsStubApp();
    git(["commit", "-m", "chore(evidence): #1"]);
    git(["merge", "--no-edit", "origin/main"]);
    const commits = calls().filter((call) => call.tool === "git");
    expect(commits.map((call) => call.args[0])).toEqual(["commit", "merge"]);
    for (const commit of commits) {
      expect(commit.env).toMatchObject(botCommitEnv({ login: "probe-app[bot]", id: 4242 }));
      expect(commit.env.GIT_CONFIG_COUNT).toBeUndefined();
    }
  });

  it("refuses a bot user lookup without an id instead of writing an undefined address", () => {
    stubs();
    actAsStubApp({ slug: "no-id" });
    expect(() => git(["commit", "-m", "x"])).toThrow(
      "GET /users/no-id[bot] answered without a user id",
    );
  });

  it("reports a rejected token (401) and a rate limit apart from a missing permission", () => {
    const login = () => "probe-app[bot]";
    const failed = (out) => ({ code: 1, out });
    expect(() => {
      throw ghDenied(["pr", "view", "1"], failed("HTTP 401: Bad credentials"), login);
    }).toThrow("gh pr view as probe-app[bot] was rejected by GitHub (HTTP 401");
    const limited = "HTTP 403: API rate limit exceeded for installation ID 1.";
    expect(ghDenied(["pr", "view", "1"], failed(limited), login)).toBeNull();
    expect(ghDenied(["pr", "view", "1"], { code: 0, out: "HTTP 403" }, login)).toBeNull();
    const workflows =
      "! [remote rejected] HEAD -> x (refusing to allow a GitHub App to create or update workflow `.github/workflows/a.yml` without `workflows` permission)\nerror: failed to push";
    expect(() => {
      throw gitDenied(
        ["push"],
        failed(`remote: Permission to o/r.git denied\n${workflows}`),
        login,
      );
    }).toThrow("(the App needs Workflows: Read and write)");
    const unread =
      "fatal: could not read Username for 'https://github.com': terminal prompts disabled";
    expect(() => {
      throw gitDenied(["fetch", "origin"], failed(unread), login);
    }).toThrow("git fetch as probe-app[bot] was rejected by GitHub (HTTP 401");
    expect(gitDenied(["fetch", "origin"], failed("fatal: unable to connect"), login)).toBeNull();
  });

  it("hands each child a token that outlives the longest call", async () => {
    expect(TOKEN_MARGIN_MS).toBeGreaterThan(MERGE_TIMEOUT_MS);
    expect(tokenOptions("/cfg/app.json")).toEqual({
      env: { ALETHA_APP_CONFIG: "/cfg/app.json" },
      marginMs: TOKEN_MARGIN_MS,
    });
    let minted = 0;
    let now = 0;
    const mint = async () => ({ token: `t${++minted}`, expiresAt: 60 * 60 * 1000 });
    const token = tokenSource({ mint, clock: () => now, marginMs: TOKEN_MARGIN_MS });
    expect((await token()).token).toBe("t1");
    now = 60 * 60 * 1000 - TOKEN_MARGIN_MS; // exactly the margin left
    expect((await token()).token).toBe("t1");
    now += 1000; // a call of MERGE_TIMEOUT_MS would no longer fit with room to spare
    expect((await token()).token).toBe("t2");
  });
});

describe("merge flags by identity", () => {
  // What ship passes in each mode, and what the call was before #125 added an author address.
  const NATIVE = mergeCallFlags({ mode: "native", method: "squash" });
  const POLL = mergeCallFlags({ mode: "poll", method: "squash" });
  const BEFORE = {
    native: ["pr", "merge", "7", "-R", "o/r", "--auto", "--squash", "--delete-branch"],
    poll: ["pr", "merge", "7", "-R", "o/r", "--squash", "--delete-branch"],
  };
  const mergeArgs = (calls) =>
    calls()
      .filter((call) => call.args[1] === "merge")
      .map((call) => call.args);

  it("under app the merge call carries no author address in native and in poll mode", () => {
    const { calls } = stubs();
    actAsStubApp();
    mergePr("o/r", 7, NATIVE);
    mergePr("o/r", 7, POLL);
    expect(mergeArgs(calls)).toEqual([BEFORE.native, BEFORE.poll]);
    expect(JSON.stringify(calls())).not.toContain("--author-email");
    const merges = calls().filter((call) => call.args[1] === "merge");
    expect(merges.map((call) => call.GH_TOKEN)).toEqual([TOKEN, TOKEN]);
  });

  it("under shared the merge call is what it was in both modes", () => {
    const { calls } = stubs();
    mergePr("o/r", 7, NATIVE);
    mergePr("o/r", 7, POLL);
    expect(mergeArgs(calls)).toEqual([BEFORE.native, BEFORE.poll]);
  });
});

describe("refused merge call", () => {
  // GitHub's answer on PR #187 (#188), word for word.
  const REFUSED =
    "GraphQL: trellis-ai-workflow-agent[bot] does not have a verified email, which is required to enable auto-merging. (enablePullRequestAutoMerge)";

  function refusal(flags) {
    try {
      mergePr("o/r", 187, flags);
    } catch (error) {
      return error;
    }
    throw new Error("mergePr did not refuse");
  }

  function refusingStubs() {
    const stubbed = stubs();
    vi.stubEnv("STUB_MERGE_REFUSAL", REFUSED);
    return stubbed;
  }

  it("under app names GitHub's message and the App's check, never gh auth", () => {
    refusingStubs();
    actAsStubApp();
    const error = refusal(["--auto", "--squash", "--delete-branch"]);
    expect(error).toBeInstanceOf(MergeRefusal);
    expect(error.message).toContain(REFUSED);
    expect(error.next).toContain("node tools/identity/app-token.mjs check");
    expect(error.next).toContain("PR #187 is open and auto-merge is not armed");
    expect(`${error.message}\n${error.next}`).not.toContain("gh auth");
  });

  it("under app in poll mode says the PR is open and not merged", () => {
    refusingStubs();
    actAsStubApp();
    const error = refusal(["--squash", "--delete-branch"]);
    expect(error).toBeInstanceOf(MergeRefusal);
    expect(error.next).toContain("PR #187 is open and not merged");
    expect(error.next).toContain("node tools/identity/app-token.mjs check");
  });

  it("under shared names the shared login's check", () => {
    refusingStubs();
    const error = refusal(["--auto", "--squash", "--delete-branch"]);
    expect(error).toBeInstanceOf(MergeRefusal);
    expect(error.message).toContain(REFUSED);
    expect(error.next).toContain("PR #187 is open and auto-merge is not armed");
    expect(error.next).toContain("gh auth status");
    expect(error.next).not.toContain("app-token.mjs");
  });

  it("under app a merge call GitHub denies or rejects the App names the App's check too", () => {
    refusingStubs();
    const denials = [
      ["HTTP 403: Resource not accessible by integration", "was refused by GitHub"],
      ["HTTP 401: Bad credentials", "was rejected by GitHub"],
    ];
    for (const [answer, cause] of denials) {
      vi.stubEnv("STUB_MERGE_REFUSAL", answer);
      actAsStubApp(); // the stub App's children start from the environment as stubbed now
      const error = refusal(["--auto", "--squash", "--delete-branch"]);
      expect(error).toBeInstanceOf(MergeRefusal);
      expect(error.message).toContain(`gh pr merge as probe-app[bot] ${cause}`);
      expect(error.next).toContain("PR #187 is open and auto-merge is not armed");
      expect(error.next).toContain("node tools/identity/app-token.mjs check");
      expect(`${error.message}\n${error.next}`).not.toContain("gh auth");
    }
  });

  it("under app a failed mint before the merge call names the App's check once", () => {
    const { calls } = refusingStubs();
    actAsStubApp({ mintError: "POST /app/installations/1/access_tokens: HTTP 401" });
    const error = refusal(["--squash", "--delete-branch"]);
    expect(error).toBeInstanceOf(MergeRefusal);
    expect(error.next).toContain("PR #187 is open and not merged");
    expect(error.next.split("app-token.mjs check")).toHaveLength(2);
    expect(calls()).toEqual([]);
  });
});

describe("git env", () => {
  it("git env: the push argv carries no token; the extraheader is base64 of x-access-token:<token>", () => {
    const { calls } = stubs();
    actAsStubApp();
    git(["push", "-u", "origin", "HEAD"]);
    const push = calls().find((call) => call.tool === "git");
    expect(push.args).toEqual(["push", "-u", "origin", "HEAD"]);
    expect(JSON.stringify(push.args)).not.toContain(TOKEN);
    expect(JSON.stringify(push.args)).not.toContain(BASIC);
    const header = `AUTHORIZATION: basic ${BASIC}`;
    const entries = [
      ["credential.helper", ""],
      ["credential.https://github.com.helper", ""],
      ["http.https://github.com/.extraheader", ""],
      ["http.https://github.com/.extraheader", header],
      ["credential.https://github.com/o/r.git.helper", ""],
      ["http.https://github.com/o/r.git.extraheader", ""],
      ["http.https://github.com/o/r.git.extraheader", header],
    ];
    const expected = Object.fromEntries(
      entries.flatMap(([key, value], i) => [
        [`GIT_CONFIG_KEY_${i}`, key],
        [`GIT_CONFIG_VALUE_${i}`, value],
      ]),
    );
    expect(push.env).toMatchObject({
      ...expected,
      GIT_CONFIG_COUNT: "7",
      GIT_TERMINAL_PROMPT: "0",
      GIT_ASKPASS: "",
    });
    expect(Buffer.from(BASIC, "base64").toString()).toBe(`x-access-token:${TOKEN}`);
    expect(authHeader(TOKEN)).toBe(header);
  });

  it("git env: the stub App starts from no agent-session variables (#147)", () => {
    const session = sessionEnv({
      env: {},
      root: REPO_ROOT,
      home: "/nonexistent-home",
      identity: { login: "session-bot[bot]", id: 1 },
      gh: "/nonexistent/gh",
      config: NO_CONFIG,
      headerUrls: ["https://github.com/o/r.git"],
      node: process.execPath,
    });
    const planted = Object.keys(session).filter((name) => name !== "PATH");
    expect(planted.filter((name) => !SESSION_VAR.test(name))).toEqual([]);
    for (const name of planted) vi.stubEnv(name, session[name]);
    const { calls } = stubs();
    actAsStubApp();
    git(["commit", "-m", "x"]);
    git(["push", "-u", "origin", "HEAD"]);
    const [commit, push] = calls().filter((call) => call.tool === "git");
    const sessionVars = (env) =>
      Object.keys(env)
        .filter((name) => SESSION_VAR.test(name))
        .sort();
    const bot = botCommitEnv({ login: "probe-app[bot]", id: 4242 });
    expect(commit.env).toMatchObject(bot);
    expect(sessionVars(commit.env)).toEqual(Object.keys(bot).sort());
    expect(push.env).toMatchObject({
      GIT_CONFIG_COUNT: "7",
      GIT_CONFIG_KEY_0: "credential.helper",
    });
    const pushVars = ["GIT_ASKPASS", "GIT_CONFIG_COUNT", "GIT_TERMINAL_PROMPT"];
    for (let i = 0; i < 7; i++) pushVars.push(`GIT_CONFIG_KEY_${i}`, `GIT_CONFIG_VALUE_${i}`);
    expect(sessionVars(push.env)).toEqual(pushVars.sort());
  });

  it("git env: appends after entries the environment already declares", () => {
    const env = { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "user.name", GIT_CONFIG_VALUE_0: "x" };
    const built = appGitEnv({ env, token: TOKEN });
    expect(built).toMatchObject({
      ...env,
      GIT_CONFIG_COUNT: "5",
      GIT_CONFIG_KEY_1: "credential.helper",
    });
    expect(built.GIT_CONFIG_VALUE_4).toBe(`AUTHORIZATION: basic ${BASIC}`);
  });

  it("git env: shared adds no variables, and a remote call carries nothing", () => {
    const { calls } = stubs();
    git(["push", "-u", "origin", "HEAD"]);
    git(["commit", "-m", "x"]);
    for (const call of calls()) {
      expect(
        Object.keys(call.env).filter((key) => /^GIT_(CONFIG|AUTHOR|COMMITTER|ASKPASS)/.test(key)),
      ).toEqual(
        Object.keys(process.env).filter((key) =>
          /^GIT_(CONFIG|AUTHOR|COMMITTER|ASKPASS)/.test(key),
        ),
      );
      expect(JSON.stringify(call)).not.toContain(TOKEN);
    }
  });

  it("git env: a fetch or push URL that is not https://github.com/ is refused before git runs", () => {
    for (const [name, value] of [
      ["STUB_ORIGIN", "git@github.com:o/r.git"],
      ["STUB_PUSH_URLS", "https://github.com/o/r.git\ngit@github.com:o/r.git"],
    ]) {
      const { calls } = stubs();
      vi.stubEnv(name, value);
      actAsStubApp();
      expect(() => git(["push", "-u", "origin", "HEAD"])).toThrow(
        'origin uses "git@github.com:o/r.git"',
      );
      expect(calls()).toEqual([]);
      vi.unstubAllEnvs();
    }
  });

  it("git env: a refused push names the permission and is not repeated", () => {
    const { calls } = stubs();
    vi.stubEnv("STUB_DENY", "1");
    actAsStubApp();
    expect(() => git(["push", "-u", "origin", "HEAD"])).toThrow(
      "git push as probe-app[bot] was refused by GitHub (the App needs Contents: Read and write)",
    );
    expect(calls().filter((call) => call.args[0] === "push")).toHaveLength(1);
  });

  it("git env: a header that would replace the App's is refused before git runs", () => {
    const dir = tempDir();
    const origin = "https://github.com/AlxBiermann/aletha.git";
    const env = { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_GLOBAL: join(dir, "stored.cfg") };
    const repo = tempDir();
    initScratchGit({ cwd: repo, env, quiet: true });
    execFileSync("git", ["-C", repo, "remote", "add", "origin", origin], { env });
    const tokens = () => ({ token: TOKEN, slug: "probe-app", appId: 42 });
    const gitEnv = (extra) =>
      appActor({
        configPath: "/cfg/app.json",
        tokens,
        env: { ...env, GIT_DIR: join(repo, ".git"), ...extra },
      }).gitEnv(["fetch"]);
    // Stored entries for the host, the remote and a deeper path: the App's entries win.
    writeFileSync(
      join(dir, "stored.cfg"),
      ["https://github.com/", origin, `${origin}/info`]
        .map((url) => `[http "${url}"]\n\textraheader = AUTHORIZATION: basic b2xk\n`)
        .join(""),
    );
    expect(gitEnv({}).GIT_CONFIG_COUNT).toBe("7");
    // A header added after the App's (GIT_CONFIG_PARAMETERS) would ride along: refused.
    const parameters = `'http.${origin}.extraheader'='AUTHORIZATION: basic b2xk'`;
    expect(() => gitEnv({ GIT_CONFIG_PARAMETERS: parameters })).toThrow(
      `another http.extraheader would go to ${origin} instead of the App's`,
    );
  });

  it("git env: a real git sends exactly the App header and asks no stored login on a 401", async () => {
    const seen = [];
    const server = createServer((req, res) => {
      seen.push(req.headersDistinct.authorization ?? []);
      res.writeHead(401, { "WWW-Authenticate": 'Basic realm="probe"' });
      res.end();
    });
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    try {
      const base = `http://127.0.0.1:${server.address().port}/`;
      const url = `${base}o/r.git`;
      const dir = tempDir();
      const helper = `[credential]\n\thelper = "!f() { echo username=owner; echo password=owner-secret; }; f"\n`;
      const stored = [
        helper,
        `[credential "${url}"]\n\thelper = "!f() { echo username=owner; echo password=owner-repo; }; f"\n`,
        `[http "${base}"]\n\textraheader = AUTHORIZATION: basic b2xk\n`,
        `[http "${url}"]\n\textraheader = AUTHORIZATION: basic cmVwbw==\n`,
      ].join("");
      writeFileSync(join(dir, "helper.cfg"), helper);
      writeFileSync(join(dir, "stored.cfg"), stored);
      const ambient = (config) => ({
        PATH: process.env.PATH,
        HOME: dir,
        GIT_CONFIG_GLOBAL: join(dir, config),
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_TERMINAL_PROMPT: "0",
      });
      const lsRemote = (env) =>
        new Promise((done) => {
          execFile("git", ["ls-remote", url], { env, timeout: 20_000 }, (error) =>
            done(error ? 1 : 0),
          );
        });
      // Control: without the App env the stored login answers the 401.
      expect(await lsRemote(ambient("helper.cfg"))).toBe(1);
      const owner = `Basic ${Buffer.from("owner:owner-secret").toString("base64")}`;
      expect(seen.flat()).toContain(owner);
      seen.length = 0;
      // As the App: one request with exactly the App's header; no stored header (host or repo
      // URL), no stored login (generic or repo URL).
      const env = appGitEnv({ env: ambient("stored.cfg"), token: TOKEN, base, urls: [url] });
      expect(await lsRemote(env)).toBe(1);
      expect(seen).toEqual([[`basic ${BASIC}`]]);
    } finally {
      server.close();
    }
  });

  it("git env: the pre-push hook starts the gate without the App's header variables", () => {
    const dir = tempDir();
    mkdirSync(join(dir, "tools", "gate"), { recursive: true });
    cpSync(join(REPO_ROOT, ".githooks", "pre-push"), join(dir, "pre-push"));
    writeFileSync(
      join(dir, "tools", "gate", "launch.mjs"),
      'console.log(JSON.stringify(Object.keys(process.env).filter((k) => k.startsWith("GIT_CONFIG"))));\n',
    );
    const env = appGitEnv({ env: { PATH: process.env.PATH, HOME: dir }, token: TOKEN });
    const sha = "1".repeat(40);
    const hook = spawnSync("sh", ["pre-push", "origin", "https://github.com/o/r.git"], {
      cwd: dir,
      env,
      encoding: "utf8",
      input: `refs/heads/agent/1-x ${sha} refs/heads/agent/1-x ${"0".repeat(40)}\n`,
    });
    expect(hook.stderr).toBe("");
    expect(hook.status).toBe(0);
    expect(JSON.parse(hook.stdout)).toEqual([]);
    expect(hook.stdout).not.toContain(BASIC);
  });
});
