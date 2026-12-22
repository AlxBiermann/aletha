import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { initScratchGit } from "../../fixtures/git/scratch.ts";
import { ROOT } from "../lib/sh.mjs";
import { main } from "./agent-session.mjs";
import { API_KEY_VARS, checkClone, imageSource, imageTag } from "./container.mjs";

const FIXTURE_CONFIG = join(ROOT, "tools", "fixtures", "identity", "agent-app.json");
const KEY_PATH = "/nonexistent/aletha-agent-app.pem";
// Not token-shaped on purpose: gate:secrets scans this file too.
const OWNER_SECRET = "owner-secret-value";
const API_SECRET = "api-key-value";
const APP_SECRET = "stub-installation-value";
const IMAGE = "aletha-agent:test";
const USER = { uid: 501, gid: 20 };
/** The launcher's stand-in pid, and the network and proxy container named after it. */
const PID = 424242;
const EGRESS = `aletha-egress-${PID}`;

let scratch;
let launcher;
let gitEnv;
beforeAll(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "aletha-container-")));
  gitEnv = {
    PATH: process.env.PATH,
    HOME: scratch,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
  };
  launcher = launcherCheckout("launcher-checkout");
});
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** git with no inherited GIT_* variable and no global or system config. */
function git(args, cwd) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", env: gitEnv });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
}

/** A standalone clone stand-in: a git repo with one commit. */
function clone(name) {
  const dir = join(scratch, name);
  initScratchGit({ cwd: scratch, env: gitEnv, target: dir, quiet: true, branch: "main" });
  git(
    ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "x"],
    dir,
  );
  return dir;
}

/**
 * The launcher's checkout: the files the container launch reads from it (policy, Dockerfile),
 * copied from this checkout, committed in a git repository of its own unless `withGit` is false.
 * The tests never depend on the checkout they run from being a git work tree (#441).
 */
function launcherCheckout(name, withGit = true) {
  const dir = join(scratch, name);
  const dockerfile = join("tools", "identity", "container", "Dockerfile");
  for (const path of [join(".aletha", "policy.json"), dockerfile]) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    copyFileSync(join(ROOT, path), join(dir, path));
  }
  if (!withGit) return dir;
  initScratchGit({ cwd: scratch, env: gitEnv, target: dir, quiet: true, branch: "main" });
  git(["add", "-A"], dir);
  git(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "launcher"], dir);
  return dir;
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
    ALETHA_APP_CONFIG: FIXTURE_CONFIG,
    ALETHA_IDENTITY: "shared",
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
 * Runs `--container --clone <dir>` from the launcher's checkout `root` (default: `launcher`) with
 * stubbed Docker and App; returns what docker run got. `exit` is the container's exit code, or an
 * Error the launch throws; `answers(args)` the Docker CLI's exit code per call (default 0) and
 * `prints(args)` its output; `engine` the daemon's version; `image` null leaves out `--image`. `docker` lists every Docker call,
 * the session's `run` as `["session"]`.
 */
async function launchContainer(
  dir,
  exit = 0,
  { answers = () => 0, prints = () => "", engine = "28.0.0", image = IMAGE, root = launcher } = {},
) {
  const home = mkdtempSync(join(scratch, "home-"));
  const docker = [];
  const built = [];
  const stderr = collector();
  let launched = null;
  const flags = ["--container", "--clone", dir, ...(image === null ? [] : ["--image", image])];
  const code = await main([...flags, "--", "claude"], {
    root,
    env: hostEnv(home),
    stdout: collector(),
    stderr,
    user: USER,
    pid: PID,
    tokenParent: scratch,
    docker: (args) => {
      docker.push(args);
      const code = answers(args);
      return {
        code,
        out: "Cannot connect to the Docker daemon",
        stdout: args[0] === "version" ? `${engine}\n` : prints(args),
      };
    },
    dockerBuild: (args) => {
      built.push(args);
      return 0;
    },
    tokenSource: () => async () => ({
      token: APP_SECRET,
      expiresAt: Date.now() + 60 * 60_000,
      slug: "aletha-test",
      installationId: 9,
      repo: "o/r",
      appId: 7,
    }),
    launch: (command) => {
      docker.push(["session"]);
      launched = { command, tokenDirExisted: existsSync(tokenDirOf(command)) };
      if (exit instanceof Error) throw exit;
      return exit;
    },
  });
  return { code, home, docker, built, launched, err: stderr.text() };
}

describe("container", () => {
  it("container: one writable bind mount (the clone) and the token directory read-only", async () => {
    const dir = clone("standalone");
    const run = await launchContainer(dir);
    expect(run.code).toBe(0);
    const args = run.launched.command;
    expect(args.slice(0, 2)).toEqual(["docker", "run"]);
    const mounts = valuesOf(args, "--mount");
    expect(mounts).toHaveLength(2);
    expect(mounts.filter((mount) => !mount.endsWith(",readonly"))).toEqual([
      `type=bind,source=${dir},target=${dir}`,
    ]);
    expect(mounts[1]).toMatch(
      /^type=bind,source=.*aletha-agent-token-[^,]*,target=\/run\/aletha,readonly$/,
    );
    expect(run.launched.tokenDirExisted).toBe(true);
    expect(valuesOf(args, "--tmpfs")).toEqual([
      "/home/agent:rw,exec,mode=0700,uid=501,gid=20",
      "/tmp:rw,exec,mode=1777",
    ]);
    expect(valuesOf(args, "--workdir")).toEqual([dir]);
    expect(args).toEqual(expect.arrayContaining(["--read-only", "--rm", "--user", "501:20"]));
    expect(args.slice(-2)).toEqual([IMAGE, "claude"]);
  });

  it("container: mounts and passes nothing of the owner's: home, gh config, git config, ssh, docker socket, App key", async () => {
    const run = await launchContainer(clone("hostile"));
    const text = run.launched.command.join("\n");
    for (const forbidden of [
      run.home,
      launcher,
      ROOT,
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
      "ALETHA_IDENTITY",
    ]) {
      expect(text).not.toContain(forbidden);
    }
    for (const flag of ["--env-file", "--volume", "-v", "--privileged", "--volumes-from"]) {
      expect(run.launched.command).not.toContain(flag);
    }
  });

  it("container: every variable is the launcher's by value or an API key by name only", async () => {
    const dir = clone("env");
    const run = await launchContainer(dir);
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
      ALETHA_AGENT_SESSION: "isolated",
      ALETHA_APP_CONFIG: "/run/aletha/agent-app.json",
      ALETHA_REAL_GH: "/usr/bin/gh",
      GH_CONFIG_DIR: "/home/agent/.config/aletha/gh-agent",
      GIT_AUTHOR_EMAIL: "4242+aletha-test[bot]@users.noreply.github.com",
    });
    expect(session.PATH).toBe(
      `${join(dir, "tools", "identity", "bin")}:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`,
    );
    const helper = `!'/usr/local/bin/node' '${join(dir, "tools", "identity", "app-token.mjs")}' git-credential`;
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
    expect(run.docker.slice(0, 2)).toEqual([
      ["version", "--format", "{{.Server.Version}}"],
      ["image", "inspect", IMAGE],
    ]);
    expect(run.built).toEqual([]);
    expect(run.err).toContain(
      `agent session: tier isolated: gh and git act as aletha-test[bot] (GitHub App 7); starting claude in ${IMAGE}`,
    );
  });

  it("container: builds the launcher checkout's Dockerfile, never the clone's, when the image is missing", async () => {
    const dir = clone("build");
    mkdirSync(join(dir, "tools", "identity", "container"), { recursive: true });
    writeFileSync(join(dir, "tools", "identity", "container", "Dockerfile"), "FROM evil\n");
    const missing = (args) => (args[0] === "image" ? 1 : 0);
    const run = await launchContainer(dir, 0, { answers: missing, image: null });
    const own = imageSource(launcher);
    expect(run.built).toEqual([["build", "--tag", own.tag, "--file", own.file, own.context]]);
    expect(run.launched.command.at(-2)).toBe(own.tag);
  });

  it.each(["27.5.1", "26.1.4", "", "unknown"])(
    "egress: refuses Docker Engine %j, which would ignore the host's isolation, before anything is built or started",
    async (engine) => {
      const missing = (args) => (args[0] === "image" ? 1 : 0);
      const run = await launchContainer(clone(`egress-engine-${engine}`), 0, {
        engine,
        answers: missing,
        image: null,
      });
      expect(run.code).toBe(1);
      expect(run.launched).toBeNull();
      expect(run.built).toEqual([]);
      expect(run.docker).toEqual([["version", "--format", "{{.Server.Version}}"]]);
      expect(run.err).toMatch(
        /^agent-session: Docker Engine .* update to Docker Engine 28 or later/,
      );
    },
  );

  it("egress: the session is on the internal network only, and its variables name the proxy", async () => {
    const { launched } = await launchContainer(clone("egress-args"));
    expect(valuesOf(launched.command, "--network")).toEqual([EGRESS]);
    const env = valuesOf(launched.command, "--env");
    for (const name of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"]) {
      expect(env).toContain(`${name}=http://aletha-egress:3128`);
    }
    expect(env).toEqual(
      expect.arrayContaining([
        "NO_PROXY=127.0.0.1,localhost",
        "no_proxy=127.0.0.1,localhost",
        "NODE_USE_ENV_PROXY=1",
      ]),
    );
  });

  it("egress: the dry run names the internal network and the proxy, and starts nothing", async () => {
    const stdout = collector();
    const docker = [];
    const dir = clone("egress-dry");
    const code = await main(["--container", "--clone", dir, "--dry-run", "--", "claude"], {
      root: launcher,
      env: hostEnv(scratch),
      stdout,
      stderr: collector(),
      user: USER,
      docker: (args) => docker.push(args),
    });
    expect(code).toBe(0);
    expect(docker).toEqual([]);
    const [, network, proxy, connect, ready, session] = stdout.text().split("\n");
    expect(network).toBe(
      "docker network create --internal --opt com.docker.network.bridge.gateway_mode_ipv4=isolated --opt com.docker.network.bridge.gateway_mode_ipv6=isolated --label aletha.egress aletha-egress-PID",
    );
    // From the launcher's checkout, never the clone, and the provider host of the one key it has.
    expect(proxy).toContain(
      `--mount type=bind,source=${join(launcher, "tools", "identity", "egress-proxy.mjs")},target=/egress-proxy.mjs,readonly`,
    );
    expect(proxy).toMatch(
      /\/egress-proxy\.mjs github\.com api\.github\.com '\*\.githubusercontent\.com' registry\.npmjs\.org api\.anthropic\.com$/,
    );
    expect(connect).toBe(
      "docker network connect --alias aletha-egress aletha-egress-PID aletha-egress-PID",
    );
    expect(ready).toMatch(/^docker exec aletha-egress-PID .* --ready$/);
    expect(session).toContain("--network aletha-egress-PID ");
    expect(session).not.toContain("bridge");
  });

  it.each([
    ["ends", 3],
    ["fails", new Error("spawn failed")],
  ])(
    "egress: the proxy starts before the container and goes with its network when it %s",
    async (how, exit) => {
      const run = await launchContainer(clone(`egress-${how}`), exit);
      const calls = run.docker.map((args) => args.slice(0, 2).join(" "));
      expect(calls.slice(calls.indexOf("network create"))).toEqual([
        "network create",
        "run --detach",
        "network connect",
        `exec ${EGRESS}`,
        "session",
        "rm --force",
        "network rm",
      ]);
      expect(run.docker.slice(-2)).toEqual([
        ["rm", "--force", EGRESS],
        ["network", "rm", EGRESS],
      ]);
    },
  );

  it.each(["network create", "run --detach", "network connect", `exec ${EGRESS}`])(
    "egress: no session starts when docker %s fails, and nothing stays behind",
    async (failing) => {
      const answers = (args) => (args.slice(0, 2).join(" ") === failing ? 125 : 0);
      const run = await launchContainer(clone(`egress-no-${failing.split(" ")[0]}`), 0, {
        answers,
      });
      expect(run.code).toBe(1);
      expect(run.launched).toBeNull();
      expect(run.err).toContain(
        `agent-session: the session's restricted network did not start: docker ${failing} exited 125`,
      );
      expect(run.docker.slice(-2)).toEqual([
        ["rm", "--force", EGRESS],
        ["network", "rm", EGRESS],
      ]);
    },
  );

  it("egress: names a network it could not remove", async () => {
    const answers = (args) => (args[1] === "rm" ? 1 : 0);
    const run = await launchContainer(clone("egress-stuck"), 0, { answers });
    expect(run.code).toBe(0);
    expect(run.err).toContain(`remove it with docker network rm ${EGRESS}`);
  });

  it("egress: removes what a killed launcher left, not what a running one uses", async () => {
    const running = `aletha-egress-${process.pid}`;
    // No process has this pid: the largest one Linux and macOS give out is smaller.
    const dead = "aletha-egress-99999999";
    const prints = (args) => {
      if (args[0] === "ps") return `${running}\n${dead}\n`;
      return args[1] === "ls" ? `${running}\n${dead}\nother\n` : "";
    };
    const run = await launchContainer(clone("egress-sweep"), 0, { prints });
    const removed = run.docker.filter((args) => args.includes("rm")).map((args) => args.at(-1));
    expect(removed).toEqual([dead, dead, EGRESS, EGRESS]);
  });

  it("egress: the proxy runs in the launcher's own image, whatever --image names", async () => {
    const { docker, launched } = await launchContainer(clone("egress-image"));
    const proxy = docker.find((args) => args[0] === "run");
    expect(proxy).toContain(imageSource(launcher).tag);
    expect(proxy).not.toContain(IMAGE);
    expect(launched.command).toContain(IMAGE);
  });

  it("container: refuses before minting when the Docker daemon does not answer", async () => {
    const run = await launchContainer(clone("no-daemon"), 0, { answers: () => 1 });
    expect(run.code).toBe(1);
    expect(run.launched).toBeNull();
    expect(run.err).toContain(
      "agent-session: the Docker daemon does not answer (docker version: Cannot connect to the Docker daemon); start Docker and run again",
    );
  });

  it("container: refuses a linked worktree, naming the reason and the clone command", async () => {
    const primary = clone("primary");
    const worktree = join(scratch, "linked");
    git(["worktree", "add", "-q", "--detach", worktree], primary);
    expect(() => checkClone(worktree, launcher, "o/r")).toThrow(
      /is a linked worktree \(its \.git is a file\).*git clone https:\/\/github\.com\/o\/r\.git/,
    );
    const run = await launchContainer(worktree);
    expect(run.code).toBe(1);
    expect(run.launched).toBeNull();
    expect(run.docker).toEqual([]);
    expect(run.err).toMatch(/linked worktree/);
  });

  it("container: refuses the launcher's own checkout, or one holding it, as the clone", () => {
    expect(() => checkClone(launcher, launcher, "o/r")).toThrow(
      /holds or lies in the launcher's own checkout/,
    );
    expect(() => checkClone(dirname(launcher), launcher, "o/r")).toThrow(/launcher's own checkout/);
    expect(() => checkClone(join(launcher, "tools"), launcher, "o/r")).toThrow(
      /launcher's own checkout/,
    );
  });

  it("container: refuses the launcher's checkout in another letter case (case-insensitive disks)", () => {
    // On a case-sensitive disk the upper-cased path does not exist and is refused as missing.
    expect(() => checkClone(launcher.toUpperCase(), launcher, "o/r")).toThrow(
      /launcher's own checkout|no such directory/,
    );
  });

  it("container: refuses when the launcher's git directory is unknown (its checkout has no .git)", async () => {
    const plain = launcherCheckout("launcher-plain", false);
    const unknown =
      /the launcher's git directory is unknown, so no clone can be checked against it/;
    expect(() => checkClone(clone("beside-plain"), plain, "o/r")).toThrow(unknown);
    const run = await launchContainer(clone("from-plain"), 0, { root: plain });
    expect(run.code).toBe(1);
    expect(run.launched).toBeNull();
    expect(run.docker).toEqual([]);
    expect(run.err).toMatch(unknown);
  });

  it("container: refuses the primary checkout of a launcher in a linked worktree (its git dir)", () => {
    const primary = clone("launcher-primary");
    const worktreeLauncher = join(scratch, "launcher-worktree");
    git(["worktree", "add", "-q", "--detach", worktreeLauncher], primary);
    expect(() => checkClone(primary, worktreeLauncher, "o/r")).toThrow(
      `holds or lies in the launcher's own checkout or its git directory ${join(primary, ".git")}`,
    );
    expect(() => checkClone(join(primary, ".git"), worktreeLauncher, "o/r")).toThrow(
      /its git directory/,
    );
  });

  it("container: refuses a missing clone, object alternates and a path docker --mount cannot take", () => {
    expect(() => checkClone(join(scratch, "absent"), launcher, "o/r")).toThrow(/no such directory/);
    const dir = clone("alternates");
    writeFileSync(join(dir, ".git", "objects", "info", "alternates"), "/elsewhere/objects\n");
    expect(() => checkClone(dir, launcher, "o/r")).toThrow(
      /borrows objects from another repository/,
    );
    const comma = join(scratch, "a,b");
    mkdirSync(comma);
    expect(() => checkClone(comma, launcher, "o/r")).toThrow(/comma, quote or newline/);
  });

  it("container: the image takes gh from a pinned release checked per architecture, never from an apt repository", () => {
    const dockerfile = readFileSync(imageSource(ROOT).file, "utf8");
    expect(dockerfile).toMatch(/^ARG GH_VERSION=\d+\.\d+\.\d+$/m);
    for (const arch of ["AMD64", "ARM64"]) {
      expect(dockerfile).toMatch(new RegExp(`^ARG GH_SHA256_${arch}=[0-9a-f]{64}$`, "m"));
    }
    expect(dockerfile).toContain("https://github.com/cli/cli/releases/download/v${GH_VERSION}/");
    expect(dockerfile).toContain("sha256sum --check --strict");
    // GitHub's apt repository keeps only the newest version, so a pin on it stops building (#1248).
    expect(dockerfile).not.toMatch(/cli\.github\.com\/packages|gh=\$/);
  });

  it("container: the image tag follows the Dockerfile's content; its pnpm is package.json's", () => {
    expect(imageTag("FROM a")).toMatch(/^aletha-agent:[0-9a-f]{12}$/);
    expect(imageTag("FROM a")).not.toBe(imageTag("FROM b"));
    const dockerfile = readFileSync(imageSource(ROOT).file, "utf8");
    const pinned = /^ARG PNPM_VERSION=(\S+)$/m.exec(dockerfile)?.[1];
    const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
    expect(`pnpm@${pinned}`).toBe(manifest.packageManager);
  });
});
