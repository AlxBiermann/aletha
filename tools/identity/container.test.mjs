import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ROOT } from "../lib/sh.mjs";
import { main } from "./agent-session.mjs";
import { API_KEY_VARS, checkStandalone, imageTag } from "./container.mjs";

const FIXTURE_CONFIG = join(ROOT, "tools", "fixtures", "identity", "agent-app.json");
const KEY_PATH = "/nonexistent/trellis-agent-app.pem";
// Not token-shaped on purpose: gate:secrets scans this file too.
const OWNER_SECRET = "owner-secret-value";
const API_SECRET = "api-key-value";
const APP_SECRET = "stub-installation-value";
const IMAGE = "trellis-agent:test";
const USER = { uid: 501, gid: 20 };

let scratch;
beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), "trellis-container-"));
});
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function git(args, cwd) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
}

/** A standalone clone stand-in: a git repo with an https origin, this repo's policy, one commit. */
function clone(name) {
  const root = join(scratch, name);
  mkdirSync(join(root, ".trellis"), { recursive: true });
  git(["init", "-q", "-b", "main", root]);
  git(["remote", "add", "origin", "https://github.com/o/r.git"], root);
  copyFileSync(join(ROOT, ".trellis", "policy.json"), join(root, ".trellis", "policy.json"));
  git(["add", "-A"], root);
  git(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "base"], root);
  return root;
}

/** A gh stand-in on its own PATH directory that answers the bot user lookup. */
function stubGhDir() {
  const bin = join(scratch, "real-gh");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "gh"), '#!/bin/sh\ncase "$2" in users/*) echo 4242 ;; esac\n');
  chmodSync(join(bin, "gh"), 0o755);
  return bin;
}

function collector() {
  const chunks = [];
  return { write: (text) => chunks.push(text), text: () => chunks.join("") };
}

/** The owner's host environment: everything the container must not get. */
function hostEnv(home) {
  return {
    PATH: `${stubGhDir()}${delimiter}${process.env.PATH}`,
    HOME: home,
    TERM: "xterm-256color",
    LANG: "en_US.UTF-8",
    GIT_CONFIG_NOSYSTEM: "1",
    GH_TOKEN: OWNER_SECRET,
    GH_CONFIG_DIR: join(home, ".config", "gh"),
    SSH_AUTH_SOCK: join(home, ".ssh", "agent.sock"),
    DOCKER_HOST: `unix://${join(home, ".docker", "run", "docker.sock")}`,
    GIT_CONFIG_PARAMETERS: "'credential.helper'='osxkeychain'",
    ANTHROPIC_API_KEY: API_SECRET,
    TRELLIS_APP_CONFIG: FIXTURE_CONFIG,
    TRELLIS_IDENTITY: "shared",
  };
}

/** The values after each `flag` in `args`. */
function valuesOf(args, flag) {
  return args.flatMap((arg, i) => (arg === flag ? [args[i + 1]] : []));
}

/** The host directory of the read-only token mount in a `docker run` argument list. */
function tokenDirOf(args) {
  return valuesOf(args, "--mount")[1].split(",")[1].slice("source=".length);
}

/**
 * Runs `--container` with stubbed Docker and App; returns what docker run got. `exit` is the
 * container's exit code, or an Error the launch throws; `answers(args)` the Docker CLI's exit code
 * per call (default 0); `image` null leaves out `--image`.
 */
async function launchContainer(root, exit = 0, { answers = () => 0, image = IMAGE } = {}) {
  const home = mkdtempSync(join(scratch, "home-"));
  const docker = [];
  const built = [];
  const stderr = collector();
  let launched = null;
  const flags = image === null ? ["--container"] : ["--container", "--image", image];
  const code = await main([...flags, "--", "claude"], {
    env: hostEnv(home),
    stdout: collector(),
    stderr,
    root,
    user: USER,
    tokenParent: scratch,
    docker: (args) => {
      docker.push(args);
      return { code: answers(args), out: "Cannot connect to the Docker daemon", stdout: "" };
    },
    dockerBuild: (args) => {
      built.push(args);
      return 0;
    },
    tokenSource: () => async () => ({
      token: APP_SECRET,
      expiresAt: Date.now() + 60 * 60_000,
      slug: "trellis-test",
      installationId: 9,
      repo: "o/r",
      appId: 7,
    }),
    launch: (command) => {
      launched = { command, tokenDirExisted: existsSync(tokenDirOf(command)) };
      if (exit instanceof Error) throw exit;
      return exit;
    },
  });
  return { code, home, docker, built, launched, err: stderr.text() };
}

describe("container", () => {
  it("container: one writable bind mount (the clone) and the token directory read-only", async () => {
    const root = clone("standalone");
    const run = await launchContainer(root);
    expect(run.code).toBe(0);
    const args = run.launched.command;
    expect(args.slice(0, 2)).toEqual(["docker", "run"]);
    const mounts = valuesOf(args, "--mount");
    expect(mounts).toHaveLength(2);
    expect(mounts.filter((mount) => !mount.endsWith(",readonly"))).toEqual([
      `type=bind,source=${root},target=${root}`,
    ]);
    expect(mounts[1]).toMatch(
      /^type=bind,source=.*trellis-agent-token-[^,]*,target=\/run\/trellis,readonly$/,
    );
    expect(run.launched.tokenDirExisted).toBe(true);
    expect(valuesOf(args, "--tmpfs")).toEqual([
      "/home/agent:rw,exec,mode=0700,uid=501,gid=20",
      "/tmp:rw,exec,mode=1777",
    ]);
    expect(args).toEqual(expect.arrayContaining(["--read-only", "--rm", "--user", "501:20"]));
    expect(args.slice(-2)).toEqual([IMAGE, "claude"]);
  });

  it("container: mounts and passes nothing of the owner's: home, gh config, git config, ssh, docker socket, App key", async () => {
    const root = clone("hostile");
    const run = await launchContainer(root);
    const text = run.launched.command.join("\n");
    for (const forbidden of [
      run.home,
      ".config/gh",
      ".gitconfig",
      ".ssh",
      "agent.sock",
      "docker.sock",
      KEY_PATH,
      FIXTURE_CONFIG,
      OWNER_SECRET,
      API_SECRET,
      APP_SECRET,
      "osxkeychain",
      "TRELLIS_IDENTITY",
    ]) {
      expect(text).not.toContain(forbidden);
    }
    for (const flag of ["--env-file", "--volume", "-v", "--privileged", "--volumes-from"]) {
      expect(run.launched.command).not.toContain(flag);
    }
  });

  it("container: every variable is the launcher's by value or an API key by name only", async () => {
    const root = clone("env");
    const run = await launchContainer(root);
    const envs = valuesOf(run.launched.command, "--env");
    const byName = envs.filter((entry) => !entry.includes("="));
    expect(byName).toEqual(["ANTHROPIC_API_KEY"]);
    expect(byName.every((name) => API_KEY_VARS.includes(name))).toBe(true);
    const pairs = envs.filter((entry) => entry.includes("=")).map((entry) => entry.split(/=(.*)/s));
    const session = Object.fromEntries(pairs.map(([name, value]) => [name, value]));
    const leaked = Object.keys(session).filter((name) => /TOKEN|SSH|DOCKER|PARAMETERS/.test(name));
    expect(leaked).toEqual([]);
    expect(session).toMatchObject({
      TERM: "xterm-256color",
      LANG: "en_US.UTF-8",
      HOME: "/home/agent",
      TRELLIS_AGENT_SESSION: "isolated",
      TRELLIS_APP_CONFIG: "/run/trellis/agent-app.json",
      TRELLIS_REAL_GH: "/usr/bin/gh",
      GH_CONFIG_DIR: "/home/agent/.config/trellis/gh-agent",
      GIT_AUTHOR_EMAIL: "4242+trellis-test[bot]@users.noreply.github.com",
    });
    expect(session.PATH).toBe(
      `${join(root, "tools", "identity", "bin")}:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`,
    );
    const helper = `!'/usr/local/bin/node' '${join(root, "tools", "identity", "app-token.mjs")}' git-credential`;
    expect(Object.values(session)).toContain(helper);
  });

  it("container: the token directory exists while the container runs and is gone after, also on failure", async () => {
    const ended = await launchContainer(clone("cleanup"), 3);
    expect(ended.code).toBe(3);
    expect(ended.launched.tokenDirExisted).toBe(true);
    expect(existsSync(tokenDirOf(ended.launched.command))).toBe(false);
    const failed = await launchContainer(clone("cleanup-fail"), new Error("spawn failed"));
    expect(failed.code).toBe(1);
    expect(failed.err).toContain("agent-session: spawn failed");
    expect(existsSync(tokenDirOf(failed.launched.command))).toBe(false);
  });

  it("container: checks the daemon, then uses a local --image without building", async () => {
    const run = await launchContainer(clone("daemon"));
    expect(run.docker).toEqual([
      ["version", "--format", "{{.Server.Version}}"],
      ["image", "inspect", IMAGE],
    ]);
    expect(run.err).toContain(
      `agent session: tier isolated: gh and git act as trellis-test[bot] (GitHub App 7); starting claude in ${IMAGE}`,
    );
  });

  it("container: refuses a linked worktree, naming the reason and the clone command", () => {
    const root = clone("primary");
    const worktree = join(scratch, "linked");
    git(["worktree", "add", "-q", "--detach", worktree], root);
    expect(() => checkStandalone(worktree, "o/r")).toThrow(
      /is a linked worktree \(its \.git is a file\).*git clone https:\/\/github\.com\/o\/r\.git/,
    );
  });

  it("container: refuses object alternates and a path docker --mount cannot take", () => {
    const root = clone("alternates");
    writeFileSync(join(root, ".git", "objects", "info", "alternates"), "/elsewhere/objects\n");
    expect(() => checkStandalone(root, "o/r")).toThrow(/borrows objects from another repository/);
    expect(() => checkStandalone("/a,b", "o/r")).toThrow(/comma, quote or newline/);
  });

  it("container: main refuses a linked worktree with exit 1 before anything is minted", async () => {
    const root = clone("primary-main");
    const worktree = join(scratch, "linked-main");
    git(["worktree", "add", "-q", "--detach", worktree], root);
    const run = await launchContainer(worktree);
    expect(run.code).toBe(1);
    expect(run.launched).toBeNull();
    expect(run.docker).toEqual([]);
    expect(run.err).toMatch(/linked worktree/);
  });

  it("container: builds the Dockerfile's image when it is missing", async () => {
    const root = clone("build");
    const dockerfile = join(root, "tools", "identity", "container", "Dockerfile");
    mkdirSync(join(root, "tools", "identity", "container"), { recursive: true });
    copyFileSync(join(ROOT, "tools", "identity", "container", "Dockerfile"), dockerfile);
    const missing = (args) => (args[0] === "image" ? 1 : 0);
    const run = await launchContainer(root, 0, { answers: missing, image: null });
    const tag = valuesOf(run.built[0], "--tag")[0];
    expect(tag).toMatch(/^trellis-agent:[0-9a-f]{12}$/);
    expect(run.built).toEqual([["build", "--tag", tag, "--file", dockerfile, dirname(dockerfile)]]);
    expect(run.launched.command.at(-2)).toBe(tag);
  });

  it("container: refuses before minting when the Docker daemon does not answer", async () => {
    const run = await launchContainer(clone("no-daemon"), 0, { answers: () => 1 });
    expect(run.code).toBe(1);
    expect(run.launched).toBeNull();
    expect(run.err).toContain(
      "agent-session: the Docker daemon does not answer (docker version: Cannot connect to the Docker daemon); start Docker and run again",
    );
  });

  it("container: the image tag follows the Dockerfile's content", () => {
    expect(imageTag("FROM a")).toMatch(/^trellis-agent:[0-9a-f]{12}$/);
    expect(imageTag("FROM a")).not.toBe(imageTag("FROM b"));
  });
});
