// The container of an isolated agent session (#132): what `agent-session.mjs --container` mounts
// and passes, as a pure `docker run` argument list, and the checks of the checkout it mounts. The
// checkout (a standalone clone) is the only writable host mount; the token directory the launcher
// keeps current is mounted read-only; home and /tmp are tmpfs; nothing else of the host is mounted
// and no host variable passes except the allowlist below. See docs/architecture.md,
// "Agent sessions".
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { run } from "../lib/sh.mjs";
import { firstLine } from "./session-check.mjs";
import { CONTAINER_CONFIG_FILE, CONTAINER_TOKEN_DIR } from "./token-file.mjs";

/** The image's Dockerfile, relative to the checkout. */
export const DOCKERFILE = join("tools", "identity", "container", "Dockerfile");
/** The session's home inside the container: a tmpfs, empty at every start. */
export const CONTAINER_HOME = "/home/agent";
/** `PATH`, `node` and the real `gh` as the image installs them. */
export const IMAGE_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";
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
export const API_KEY_VARS = [
  "ANTHROPIC_API_KEY",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "OPENROUTER_API_KEY",
];
/** The longest a `docker version` or `docker image inspect` call may take. */
const DOCKER_TIMEOUT_MS = 30_000;
/** Characters `docker run --mount` cannot take in a path without quoting. */
const UNMOUNTABLE = /[,"\n]/;

/** The image tag for the Dockerfile text: `trellis-agent:<first 12 hex of its sha256>`. Pure. */
export function imageTag(dockerfileText) {
  return `trellis-agent:${createHash("sha256").update(dockerfileText).digest("hex").slice(0, 12)}`;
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

/**
 * The image to run: `explicit` (`--image`, must exist locally), else the tag of `root`'s
 * Dockerfile, built when missing. Refuses when the Docker daemon does not answer. `io.docker(args)`
 * and `io.dockerBuild(args, env)` replace the Docker CLI in tests.
 */
export function ensureImage(io, root, explicit) {
  const opts = { env: io.env, replaceEnv: true, timeout: DOCKER_TIMEOUT_MS };
  const docker = io.docker ?? ((args) => run("docker", args, opts));
  const server = docker(["version", "--format", "{{.Server.Version}}"]);
  if (server.code !== 0) {
    throw new Error(
      `the Docker daemon does not answer (docker version: ${firstLine(server.out)}); start Docker and run again`,
    );
  }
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
 * The clone command a refusal names: a standalone clone of `repo`, then the install and the
 * harness inside the container.
 */
function cloneHint(repo) {
  return (
    `clone the repository standalone and start there: git clone https://github.com/${repo}.git <dir>, ` +
    "then in <dir>: node tools/identity/agent-session.mjs --container -- pnpm install --frozen-lockfile, " +
    "and node tools/identity/agent-session.mjs --container -- <omp|claude>"
  );
}

/**
 * Refuses a checkout the container cannot hold whole: a linked worktree or submodule (`.git` is a
 * file pointing at a git directory outside it: writable there, its `config` or hooks would run in
 * the host's next git call with the owner's credentials), a checkout without a `.git` directory,
 * object alternates (objects outside the mount), and a path `--mount` cannot take.
 */
export function checkStandalone(root, repo) {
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

/** The environment `sessionEnv` starts from inside: the image's PATH, the tmpfs home, terminal and locale. Pure. */
export function containerBaseEnv(hostEnv) {
  const passed = PASSED_VARS.filter((name) => hostEnv[name]).map((name) => [name, hostEnv[name]]);
  return { ...Object.fromEntries(passed), PATH: IMAGE_PATH, HOME: CONTAINER_HOME };
}

/** The API key variable names set in `hostEnv`. Pure. */
export function apiKeyNames(hostEnv) {
  return API_KEY_VARS.filter((name) => hostEnv[name]);
}

/**
 * The `docker run` arguments, pure: `root` mounted read-write at its own path (git's paths stay
 * valid) and as working directory, `tokenDir` read-only at /run/trellis, tmpfs home and /tmp
 * owned by `user` (`{ uid, gid }`, the host user, so files in the clone stay the owner's), a
 * read-only root filesystem, no capabilities, `session` by value and `keyNames` by name, then
 * `image` and `command`. The network is Docker's default bridge: egress is not restricted.
 */
export function containerArgs({ root, tokenDir, image, user, session, keyNames, tty, command }) {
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
    "bridge",
    "--hostname",
    "trellis-agent",
    "--mount",
    `type=bind,source=${root},target=${root}`,
    "--mount",
    `type=bind,source=${tokenDir},target=${CONTAINER_TOKEN_DIR},readonly`,
    "--tmpfs",
    `${CONTAINER_HOME}:rw,exec,mode=0700,${owner}`,
    "--tmpfs",
    "/tmp:rw,exec,mode=1777",
    "--workdir",
    root,
    ...env,
    ...keys,
    image,
    ...command,
  ];
}
