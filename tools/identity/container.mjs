// The container of an isolated agent session (#132): what `agent-session.mjs --container` mounts
// and passes, as a pure `docker run` argument list, and the checks of the clone it mounts. The
// clone (standalone, apart from the launcher's own checkout) is the only writable host mount; the
// token directory the launcher keeps current is mounted read-only; home and /tmp are tmpfs;
// nothing else of the host is mounted and no host variable passes except the allowlist below.
// Its network is an internal one whose only way out is the proxy container (egress-proxy.mjs) that
// `startEgress` starts before the session and removes after it (#354).
// See docs/architecture/agent-sessions.md.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { run } from "../lib/sh.mjs";
import { EGRESS_PORT, PROVIDER_HOSTS, egressHosts } from "./egress-proxy.mjs";
import { GITHUB_URL, firstLine, probePath } from "./session-check.mjs";
import { CONTAINER_CONFIG_FILE, CONTAINER_TOKEN_DIR } from "./token-file.mjs";

/** The image's Dockerfile, relative to the checkout. */
const DOCKERFILE = join("tools", "identity", "container", "Dockerfile");
/** The session's home inside the container: a tmpfs, empty at every start. */
export const CONTAINER_HOME = "/home/agent";
/** `PATH`, `node` and the real `gh` as the image installs them. */
const IMAGE_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";
export const IMAGE_NODE = "/usr/local/bin/node";
export const IMAGE_GH = "/usr/bin/gh";
/** The App config inside the container: `{ appId, tokenFile }`, no key. */
export const CONTAINER_CONFIG = `${CONTAINER_TOKEN_DIR}/${CONTAINER_CONFIG_FILE}`;
/** Host variables passed by value: terminal and locale only. */
const PASSED_VARS = ["TERM", "COLORTERM", "LANG", "LC_ALL"];
/**
 * The model providers' API key variables a harness reads. Passed by name only (`--env NAME`), so
 * the Docker CLI copies the value from its own environment and argv never holds it.
 */
export const API_KEY_VARS = Object.keys(PROVIDER_HOSTS);
/** The proxy's name on the session's network, and its file in its container. */
const EGRESS_ALIAS = "aletha-egress";
const EGRESS_FILE = "/egress-proxy.mjs";
/** The label of every network and proxy container of a session; a name ends in the launcher's pid. */
const EGRESS_LABEL = "aletha.egress";
const EGRESS_NAME = /^aletha-egress-([1-9][0-9]*)$/;
/** The first Docker Engine with bridge gateway mode `isolated`: no address of the host on the network. */
const MIN_ENGINE = 28;
/** The longest a `docker` call other than the build and the session itself may take. */
const DOCKER_TIMEOUT_MS = 30_000;
/** Characters `docker run --mount` cannot take in a path without quoting. */
const UNMOUNTABLE = /[,"\n]/;
/** What a dry run prints for the values only a launch knows, and the line saying so. */
export const DRY_RUN = {
  identity: { login: "APP-SLUG[bot]", id: "BOT-ID" },
  tokenDir: "TOKEN-DIR",
  pid: "PID",
  note: "agent session: dry run; nothing is built, minted or created. TOKEN-DIR, APP-SLUG, BOT-ID and PID stand for what a launch fills in",
};

/** The image tag for the Dockerfile text: `aletha-agent:<first 12 hex of its sha256>`. Pure. */
export function imageTag(dockerfileText) {
  return `aletha-agent:${createHash("sha256").update(dockerfileText).digest("hex").slice(0, 12)}`;
}

/** The tag and build context of `root`'s Dockerfile. */
export function imageSource(root) {
  const file = join(root, DOCKERFILE);
  return { tag: imageTag(readFileSync(file, "utf8")), file, context: dirname(file) };
}

/** A word as a POSIX shell reads it: bare when it holds no special character. Pure. */
function shellWord(word) {
  return /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;
}

/** The `docker` command line of `args`, quoted for a POSIX shell. Pure. */
export function dockerLine(args) {
  return ["docker", ...args].map(shellWord).join(" ");
}

/** Runs `docker build` with its output on stderr; returns the exit code. */
function dockerBuild(args, env) {
  return spawnSync("docker", args, { stdio: ["ignore", 2, 2], env }).status ?? 1;
}

/** The Docker CLI of `io`, run to its end: `docker(args)` → `{ code, stdout, out }`. */
function dockerCli(io) {
  const opts = { env: io.env, replaceEnv: true, timeout: DOCKER_TIMEOUT_MS };
  return io.docker ?? ((args) => run("docker", args, opts));
}

/**
 * Refuses a Docker Engine before `MIN_ENGINE`, or one whose version it cannot read: an older one
 * takes the option that keeps the host off the session's network (`egressCalls`) without a word
 * and ignores it. Pure.
 */
function checkEngine(version) {
  const major = Number(/^(\d+)\./.exec(version)?.[1] ?? 0);
  if (major >= MIN_ENGINE) return;
  throw new Error(
    `Docker Engine ${version === "" ? "of unknown version" : version} cannot keep the host's own services out of a session's reach; update to Docker Engine ${String(MIN_ENGINE)} or later and run again`,
  );
}

/**
 * The image to run: `explicit` (`--image`, must exist locally), else the tag of `root`'s
 * Dockerfile, built when missing. Refuses when the Docker daemon does not answer or is too old
 * (`checkEngine`), before anything is built or minted. `io.docker(args)`
 * and `io.dockerBuild(args, env)` replace the Docker CLI in tests.
 */
export function ensureImage(io, root, explicit) {
  const docker = dockerCli(io);
  const server = docker(["version", "--format", "{{.Server.Version}}"]);
  if (server.code !== 0) {
    throw new Error(
      `the Docker daemon does not answer (docker version: ${firstLine(server.out)}); start Docker and run again`,
    );
  }
  checkEngine(server.stdout.trim());
  const source = explicit === null ? imageSource(root) : null;
  const image = source?.tag ?? explicit;
  if (docker(["image", "inspect", image]).code === 0) return image;
  if (source === null) throw new Error(`no local image ${image}; build it or leave out --image`);
  io.stderr.write(`agent session: building ${image} from ${DOCKERFILE}\n`);
  const built = (io.dockerBuild ?? dockerBuild)(
    ["build", "--tag", image, "--file", source.file, source.context],
    io.env,
  );
  if (built !== 0) throw new Error(`docker build exited ${built}`);
  return image;
}

/**
 * What a refusal tells to do: a standalone clone of `repo`, and the launcher started from a
 * checkout the container cannot write, naming the clone.
 */
function cloneHint(repo) {
  return (
    `make a standalone clone (git clone ${GITHUB_URL}${repo}.git <dir>) and start from a checkout the container cannot write, such as the primary one: ` +
    "node tools/identity/agent-session.mjs --container --clone <dir> -- pnpm install --frozen-lockfile, " +
    "then --container --clone <dir> -- <omp|claude>"
  );
}

/** Whether path `a` is `b` or lies inside it. */
function within(a, b) {
  return a === b || a.startsWith(`${b}${sep}`);
}

/** `path` resolved through symlinks in the case the disk stores (`realpath(3)`), or null. */
function canonical(path) {
  return probePath(resolve(path), realpathSync.native);
}

/**
 * What the clone must neither hold nor lie in: the launcher's checkout and its git common dir
 * (for a launcher in a linked worktree, the primary checkout's `.git`, whose config and hooks the
 * host runs). git runs in the launcher's checkout, which the container cannot write, without
 * inherited `GIT_*` variables; when it cannot name the common dir, the launcher refuses.
 */
function launcherPaths(launcherRoot) {
  const env = { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" };
  const args = ["rev-parse", "--path-format=absolute", "--git-common-dir"];
  const common = run("git", args, { cwd: launcherRoot, env, replaceEnv: true });
  const paths = [launcherRoot, common.stdout.trim()].map(canonical);
  if (common.code !== 0 || paths.includes(null)) {
    throw new Error(
      `git rev-parse --git-common-dir in the launcher's checkout ${launcherRoot} exited ${common.code}: ${firstLine(common.out)}; the launcher's git directory is unknown, so no clone can be checked against it`,
    );
  }
  return paths;
}

/**
 * The clone `dir` (resolved, in the disk's letter case) after its checks: it neither holds nor
 * lies in the launcher's checkout or git common dir (the container writes the clone, so the host
 * must never run code, read policy or call git there), and it is standalone (`checkStandalone`).
 */
export function checkClone(dir, launcherRoot, repo) {
  const clone = canonical(dir);
  if (clone === null) throw new Error(`--clone ${dir}: no such directory; ${cloneHint(repo)}`);
  const own = launcherPaths(launcherRoot).find(
    (path) => within(clone, path) || within(path, clone),
  );
  if (own !== undefined) {
    throw new Error(
      `--clone ${clone} holds or lies in the launcher's own checkout or its git directory ${own}: the container writes the clone, so the host must never run code from it; ${cloneHint(repo)}`,
    );
  }
  checkStandalone(clone, repo);
  return clone;
}

/**
 * Refuses a clone the container cannot hold whole: a linked worktree or submodule (`.git` is a
 * file pointing at a git directory outside it: writable there, its `config` or hooks would run in
 * the host's next git call with the owner's credentials), a checkout without a `.git` directory,
 * object alternates (objects outside the mount), and a path `--mount` cannot take.
 */
function checkStandalone(root, repo) {
  if (UNMOUNTABLE.test(root)) {
    throw new Error(
      `${root}: the path holds a comma, quote or newline, which docker --mount cannot take; ${cloneHint(repo)}`,
    );
  }
  const dotGit = join(root, ".git");
  let stat;
  try {
    stat = lstatSync(dotGit);
  } catch {
    throw new Error(`${root} has no .git directory; ${cloneHint(repo)}`);
  }
  if (stat.isFile()) {
    throw new Error(
      `${root} is a linked worktree (its .git is a file): its git directory lies in another checkout's .git, which the container may not write, because a config or hook written there runs on the host with the owner's credentials; ${cloneHint(repo)}`,
    );
  }
  if (!stat.isDirectory()) throw new Error(`${dotGit} is not a directory; ${cloneHint(repo)}`);
  if (existsSync(join(dotGit, "objects", "info", "alternates"))) {
    throw new Error(
      `${root} borrows objects from another repository (.git/objects/info/alternates), which the container cannot reach; ${cloneHint(repo)}`,
    );
  }
}

/** Refuses an App config without the key: one with `tokenFile` is already inside a container. */
export function checkHostConfig(config) {
  if (config.tokenFile === undefined) return;
  throw new Error(
    "the App config reads a token file, so this already is an isolated session; --container starts on the host",
  );
}

/** The environment `sessionEnv` starts from inside: the image's PATH, the tmpfs home, terminal and locale. Pure. */
export function containerBaseEnv(hostEnv) {
  const passed = PASSED_VARS.filter((name) => hostEnv[name]).map((name) => [name, hostEnv[name]]);
  return { ...Object.fromEntries(passed), PATH: IMAGE_PATH, HOME: CONTAINER_HOME };
}

/** The API key variable names set in `hostEnv`. Pure. */
export function apiKeyNames(hostEnv) {
  return API_KEY_VARS.filter((name) => hostEnv[name]);
}

/** The variables that lead a session's tools to the proxy (Node's `fetch` needs the last). Pure. */
export function egressEnv() {
  const proxy = `http://${EGRESS_ALIAS}:${String(EGRESS_PORT)}`;
  const local = "127.0.0.1,localhost";
  return {
    HTTPS_PROXY: proxy,
    https_proxy: proxy,
    HTTP_PROXY: proxy,
    http_proxy: proxy,
    NO_PROXY: local,
    no_proxy: local,
    NODE_USE_ENV_PROXY: "1",
  };
}

/** The name of the network and of the proxy container of the launcher process `pid`. */
export const egressName = (pid) => `aletha-egress-${String(pid)}`;

/**
 * The Docker calls that open a session's way out, in order, pure: the internal network `name`
 * (`isolated`: the host gets no address on it, so the host's own services are out of reach too;
 * `checkEngine` refuses an engine that ignores this), the proxy container of the same name on the default bridge with
 * `root`'s egress-proxy.mjs, allowing the hosts of `keyNames`, its place on the network, and the
 * wait until it listens. `image` is the launcher's own, so it has Node.
 */
export function egressCalls({ name, root, image, user, keyNames }) {
  const script = join(root, "tools", "identity", "egress-proxy.mjs");
  const isolated = ["ipv4", "ipv6"].flatMap((family) => [
    "--opt",
    `com.docker.network.bridge.gateway_mode_${family}=isolated`,
  ]);
  return [
    ["network", "create", "--internal", ...isolated, "--label", EGRESS_LABEL, name],
    [
      "run",
      "--detach",
      "--rm",
      "--init",
      "--name",
      name,
      "--label",
      EGRESS_LABEL,
      "--user",
      `${user.uid}:${user.gid}`,
      "--read-only",
      "--cap-drop",
      "ALL",
      "--security-opt",
      "no-new-privileges",
      "--network",
      "bridge",
      "--mount",
      `type=bind,source=${script},target=${EGRESS_FILE},readonly`,
      image,
      IMAGE_NODE,
      EGRESS_FILE,
      ...egressHosts(keyNames),
    ],
    ["network", "connect", "--alias", EGRESS_ALIAS, name, name],
    ["exec", name, IMAGE_NODE, EGRESS_FILE, "--ready"],
  ];
}

/** Whether the process `pid` runs (another user's counts). */
function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

/** Removes the proxy container `name` and its network; the last call's result. */
function removeEgress(docker, name) {
  docker(["rm", "--force", name]);
  return docker(["network", "rm", name]);
}

/** Removes what a launcher that was killed left behind: names whose pid no longer runs, or is ours. */
function sweepEgress(docker, pid) {
  const filter = ["--filter", `label=${EGRESS_LABEL}`, "--format"];
  const containers = docker(["ps", "--all", ...filter, "{{.Names}}"]).stdout;
  const networks = docker(["network", "ls", ...filter, "{{.Name}}"]).stdout;
  for (const name of new Set(`${containers}\n${networks}`.split("\n"))) {
    const owner = Number(EGRESS_NAME.exec(name)?.[1] ?? 0);
    if (owner !== 0 && (owner === pid || !isAlive(owner))) removeEgress(docker, name);
  }
}

/**
 * Opens the session's way out (`egressCalls` with `session`'s `root`, `image`, `user` and
 * `keyNames`) and returns `{ network, stop() }`; `stop` removes the proxy and the network once the
 * session's container is gone. A call that fails removes what the earlier ones made and throws.
 */
export function startEgress(io, session) {
  const docker = dockerCli(io);
  const pid = io.pid ?? process.pid;
  const name = egressName(pid);
  sweepEgress(docker, pid);
  for (const args of egressCalls({ ...session, name })) {
    const { code, out } = docker(args);
    if (code === 0) continue;
    removeEgress(docker, name);
    throw new Error(
      `the session's restricted network did not start: docker ${args.slice(0, 2).join(" ")} exited ${code}: ${firstLine(out)}`,
    );
  }
  const stop = () => {
    const { code, out } = removeEgress(docker, name);
    if (code === 0) return;
    io.stderr.write(
      `agent session: the network ${name} is still there (${firstLine(out)}); remove it with docker network rm ${name}\n`,
    );
  };
  return { network: name, stop };
}

/**
 * The `docker run` arguments, pure: `clone` mounted read-write at its own path (git's paths stay
 * valid) and as working directory, `tokenDir` read-only at /run/aletha, tmpfs home and /tmp
 * owned by `user` (`{ uid, gid }`, the host user, so files in the clone stay the owner's), a
 * read-only root filesystem, no capabilities, `session` by value and `keyNames` by name, then
 * `image` and `command`. `network` is the internal network of `startEgress`, the only one.
 */
export function containerArgs(options) {
  const { clone, tokenDir, network, image, user, session, keyNames, tty, command } = options;
  const env = Object.entries(session).flatMap(([name, value]) => ["--env", `${name}=${value}`]);
  const keys = keyNames.flatMap((name) => ["--env", name]);
  const owner = `uid=${user.uid},gid=${user.gid}`;
  return [
    "run",
    "--rm",
    "--init",
    "--interactive",
    ...(tty ? ["--tty"] : []),
    "--user",
    `${user.uid}:${user.gid}`,
    "--read-only",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges",
    "--network",
    network,
    "--hostname",
    "aletha-agent",
    "--mount",
    `type=bind,source=${clone},target=${clone}`,
    "--mount",
    `type=bind,source=${tokenDir},target=${CONTAINER_TOKEN_DIR},readonly`,
    "--tmpfs",
    `${CONTAINER_HOME}:rw,exec,mode=0700,${owner}`,
    "--tmpfs",
    "/tmp:rw,exec,mode=1777",
    "--workdir",
    clone,
    ...env,
    ...keys,
    image,
    ...command,
  ];
}
