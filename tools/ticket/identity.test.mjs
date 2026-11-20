import { execFile, spawnSync } from "node:child_process";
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
import { appActor } from "./actor.mjs";
import { ambientGhJson, gh, ghJson, ghOk, git, useActor } from "./github.mjs";
import {
  appGitEnv,
  authHeader,
  botCommitEnv,
  ghPermission,
  identityLines,
  selectIdentity,
} from "./identity.mjs";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
// Not a GitHub token format: gate:secrets must find nothing here.
const TOKEN = "app-installation-token-for-tests";
const BASIC = Buffer.from(`x-access-token:${TOKEN}`).toString("base64");
const APP = { identity: { agent: "app" } };
const NO_CONFIG = "/nonexistent/agent-app.json";

const tempDirs = [];
function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "trellis-identity-"));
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
      reason: 'identity.agent is "shared" in .trellis/policy.json',
    });
    expect(select({})).toEqual({
      kind: "shared",
      reason: 'identity.agent is not set in .trellis/policy.json (default "shared")',
    });
  });

  it("acts as the App under policy app with a config, for every command but coverage", () => {
    for (const command of ["lint", "new", "next", "start", "ship", "block"]) {
      expect(select(APP, { TRELLIS_APP_CONFIG: "/cfg/app.json" }, command)).toEqual({
        kind: "app",
        reason: 'identity.agent is "app" in .trellis/policy.json',
        configPath: "/cfg/app.json",
      });
    }
  });

  it("refuses app without a config, naming the path and both ways on", () => {
    const run = () => select(APP, { TRELLIS_APP_CONFIG: NO_CONFIG }, "start", false);
    expect(run).toThrow(`identity.agent is "app", but there is no App config at ${NO_CONFIG}`);
    try {
      run();
    } catch (error) {
      expect(error.next).toContain("owner checklist step 3 on #29");
      expect(error.next).toContain("TRELLIS_IDENTITY=shared");
    }
  });

  it("lets TRELLIS_IDENTITY=shared override app for one invocation, with its reason", () => {
    expect(select(APP, { TRELLIS_IDENTITY: "shared" }, "ship", false)).toEqual({
      kind: "shared",
      reason: 'TRELLIS_IDENTITY=shared overrides identity.agent "app"',
    });
  });

  it("refuses any other TRELLIS_IDENTITY value, under either policy", () => {
    for (const policy of [APP, { identity: { agent: "shared" } }, {}]) {
      for (const value of ["bot", "app", "", "Shared"]) {
        expect(() => select(policy, { TRELLIS_IDENTITY: value })).toThrow(
          `TRELLIS_IDENTITY=${JSON.stringify(value)} is not a valid override; only "shared" is`,
        );
      }
    }
  });

  it("keeps coverage on the ambient credentials under app, also without a config", () => {
    expect(select(APP, { TRELLIS_APP_CONFIG: NO_CONFIG }, "coverage", false)).toEqual({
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

// A stub `gh` and `git` that log each call (argv and the token-bearing variables) to calls.jsonl.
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
if (args[0] === "api" && args[1].startsWith("users/")) {
  process.stdout.write(JSON.stringify({ id: 4242, login: decodeURIComponent(args[1].slice(6)) }));
  process.exit(0);
}
process.stdout.write(JSON.stringify({ ok: true }) + "\\n");
`;

const STUB_GIT = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
if (args[0] === "remote") {
  process.stdout.write((process.env.STUB_ORIGIN ?? "https://github.com/o/r.git") + "\\n");
  process.exit(0);
}
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith("GIT_")));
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

/** Acts as a stub App: `tokens` answers like `appTokenSource`, or throws `mintError`. */
function actAsStubApp({ mintError = null } = {}) {
  const tokens = () => {
    if (mintError !== null) throw new Error(mintError);
    return { token: TOKEN, slug: "probe-app", appId: 42, expiresAt: Date.now() + 3_600_000 };
  };
  useActor(() => appActor({ configPath: "/cfg/app.json", tokens, env: process.env }));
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
    git(["commit", "-m", "chore(evidence): #1"], { as: "commit" });
    const commit = calls().find((call) => call.tool === "git");
    expect(commit.env).toMatchObject(botCommitEnv({ login: "probe-app[bot]", id: 4242 }));
    expect(commit.env.GIT_AUTHOR_EMAIL).toBe("4242+probe-app[bot]@users.noreply.github.com");
    expect(commit.env.GIT_CONFIG_COUNT).toBeUndefined();
  });
});

describe("git env", () => {
  it("git env: the push argv carries no token; the extraheader is base64 of x-access-token:<token>", () => {
    const { calls } = stubs();
    actAsStubApp();
    git(["push", "-u", "origin", "HEAD"], { as: "remote" });
    const push = calls().find((call) => call.tool === "git");
    expect(push.args).toEqual(["push", "-u", "origin", "HEAD"]);
    expect(JSON.stringify(push.args)).not.toContain(TOKEN);
    expect(JSON.stringify(push.args)).not.toContain(BASIC);
    expect(push.env).toMatchObject({
      GIT_CONFIG_COUNT: "4",
      GIT_CONFIG_KEY_0: "credential.helper",
      GIT_CONFIG_VALUE_0: "",
      GIT_CONFIG_KEY_1: "credential.https://github.com.helper",
      GIT_CONFIG_VALUE_1: "",
      GIT_CONFIG_KEY_2: "http.https://github.com/.extraheader",
      GIT_CONFIG_VALUE_2: "",
      GIT_CONFIG_KEY_3: "http.https://github.com/.extraheader",
      GIT_CONFIG_VALUE_3: `AUTHORIZATION: basic ${BASIC}`,
      GIT_TERMINAL_PROMPT: "0",
      GIT_ASKPASS: "",
    });
    expect(Buffer.from(BASIC, "base64").toString()).toBe(`x-access-token:${TOKEN}`);
    expect(authHeader(TOKEN)).toBe(`AUTHORIZATION: basic ${BASIC}`);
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
    git(["push", "-u", "origin", "HEAD"], { as: "remote" });
    git(["commit", "-m", "x"], { as: "commit" });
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

  it("git env: a remote that is not https://github.com/ is refused before git runs", () => {
    const { calls } = stubs();
    vi.stubEnv("STUB_ORIGIN", "git@github.com:o/r.git");
    actAsStubApp();
    expect(() => git(["push", "-u", "origin", "HEAD"], { as: "remote" })).toThrow(
      'origin uses "git@github.com:o/r.git"',
    );
    expect(calls()).toEqual([]);
  });

  it("git env: a refused push names the permission and is not repeated", () => {
    const { calls } = stubs();
    vi.stubEnv("STUB_DENY", "1");
    actAsStubApp();
    expect(() => git(["push", "-u", "origin", "HEAD"], { as: "remote" })).toThrow(
      "git push as probe-app[bot] was refused by GitHub (the App needs Contents: Read and write)",
    );
    expect(calls().filter((call) => call.args[0] === "push")).toHaveLength(1);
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
      const dir = tempDir();
      const helper = `[credential]\n\thelper = "!f() { echo username=owner; echo password=owner-secret; }; f"\n`;
      writeFileSync(join(dir, "helper.cfg"), helper);
      writeFileSync(
        join(dir, "both.cfg"),
        `${helper}[http "${base}"]\n\textraheader = AUTHORIZATION: basic b2xk\n`,
      );
      const ambient = (config) => ({
        PATH: process.env.PATH,
        HOME: dir,
        GIT_CONFIG_GLOBAL: join(dir, config),
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_TERMINAL_PROMPT: "0",
      });
      const lsRemote = (env) =>
        new Promise((done) => {
          execFile("git", ["ls-remote", `${base}o/r.git`], { env, timeout: 20_000 }, (error) =>
            done(error ? 1 : 0),
          );
        });
      // Control: without the App env the stored login answers the 401.
      expect(await lsRemote(ambient("helper.cfg"))).toBe(1);
      const owner = `Basic ${Buffer.from("owner:owner-secret").toString("base64")}`;
      expect(seen.flat()).toContain(owner);
      seen.length = 0;
      // As the App: one request with exactly the App's header, no stored header, no stored login.
      const env = appGitEnv({ env: ambient("both.cfg"), token: TOKEN, base });
      expect(await lsRemote(env)).toBe(1);
      expect(seen).toEqual([[`basic ${BASIC}`]]);
    } finally {
      server.close();
    }
  }, 30_000);

  it("git env: the pre-push hook starts the gate without the App's header variables", () => {
    const dir = tempDir();
    mkdirSync(join(dir, "tools", "gate"), { recursive: true });
    cpSync(join(REPO_ROOT, ".githooks", "pre-push"), join(dir, "pre-push"));
    writeFileSync(
      join(dir, "tools", "gate", "run.mjs"),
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
