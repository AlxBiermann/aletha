// `node tools/identity/agent-session.mjs doctor` (#132): which tier this session really is in.
// It reads the tier the launcher claimed (TRELLIS_AGENT_SESSION), observes every credential source
// a process of this session could reach, each read-only and without printing a secret (a stored
// gh login by login and storage, files by path, the keychain by exit code, variables by name), and
// judges the claim with a pure function: exit 1 when the session claims a tier it does not have.
// See docs/architecture.md, "Agent sessions".
import { accessSync, constants, existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join, sep } from "node:path";
import { run } from "../lib/sh.mjs";
import { appConfigPath, readAppConfig } from "./app-token.mjs";
import {
  BIN_DIR,
  GITHUB_URL,
  SESSION_ENV,
  TOKEN_VAR,
  gitHelperFinding,
  githubHeaders,
  headerFinding,
  netrcFinding,
  probeGhLogin,
} from "./session-check.mjs";

/** The tiers, weakest first. */
const TIERS = ["none", "convention", "isolated"];
/** The prefix of a GitHub App installation token; any other token can be the owner's. */
const INSTALLATION_PREFIX = "ghs_";
/** Files a container runtime leaves in the root of a container (Docker, Podman). */
const CONTAINER_MARKERS = ["/.dockerenv", "/run/.containerenv"];
/** `security`'s exit code when no keychain item matches. */
const NOT_IN_KEYCHAIN = 44;
const PROBE_TIMEOUT_MS = 30_000;
/** Files in `~/.ssh` that hold no private key. */
const NOT_A_KEY = /^(known_hosts.*|config|authorized_keys.*|.*\.pub)$/;

function readable(file) {
  try {
    accessSync(file, constants.R_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

function realOrNull(path) {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

/** The first executable `gh` on `path`, or null. */
function firstGh(path) {
  for (const dir of (path ?? "").split(delimiter).filter(Boolean)) {
    try {
      accessSync(join(dir, "gh"), constants.X_OK);
      return join(dir, "gh");
    } catch {
      // not here
    }
  }
  return null;
}

/** A keychain item for `gh:github.com` (gh's stored login): exit code only, never `-w`. */
function keychainFinding(platform) {
  if (platform !== "darwin") return null;
  const args = ["find-generic-password", "-s", "gh:github.com"];
  const result = run("security", args, { timeout: PROBE_TIMEOUT_MS });
  if (result.code === 0) return "the item exists; its secret is not read";
  return result.code === NOT_IN_KEYCHAIN ? null : `unrecognised: security exited ${result.code}`;
}

/** Readable files in `~/.ssh` other than public keys, `known_hosts`, `config`; by name, never opened. */
function sshKeyFinding(home) {
  let names;
  try {
    names = readdirSync(join(home, ".ssh"));
  } catch {
    return null;
  }
  const keys = names.filter((name) => !NOT_A_KEY.test(name));
  const found = keys.filter((name) => readable(join(home, ".ssh", name)));
  return found.length > 0 ? found.sort().join(", ") : null;
}

/** A Docker daemon this session could drive (it can mount the host's files): socket or `DOCKER_HOST`. */
function dockerFinding(env, home) {
  if (env.DOCKER_HOST) return "DOCKER_HOST is set";
  const sockets = [
    "/var/run/docker.sock",
    "/run/docker.sock",
    join(home, ".docker", "run", "docker.sock"),
  ];
  return sockets.find((socket) => existsSync(socket)) ?? null;
}

/** The App's token source per the App config: `key` or `file` (each readable or not), or `none`. */
function appSource(env) {
  try {
    const config = readAppConfig(appConfigPath(env));
    const path = config.tokenFile ?? config.privateKeyFile;
    return {
      kind: config.tokenFile === undefined ? "key" : "file",
      path,
      readable: readable(path),
    };
  } catch {
    return { kind: "none" };
  }
}

/** Whether the git common dir of `root` lies inside its working tree (a standalone clone). */
function commonDirInside(root, env) {
  const args = ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"];
  const result = run("git", args, { cwd: root, env, replaceEnv: true });
  const [top, common] = result.stdout.split("\n").map((line) => realOrNull(line.trim()));
  if (result.code !== 0 || !top || !common) return false;
  return common.startsWith(`${top}${sep}`);
}

/** The owner's credential sources this session reaches, each a finding or null. */
function observeOwnerSources({ env, root, home, platform }) {
  const configHome = env.XDG_CONFIG_HOME || join(home, ".config");
  const hosts = join(configHome, "gh", "hosts.yml");
  const probeEnv = Object.fromEntries(
    Object.entries(env).filter(([name]) => name !== "GH_CONFIG_DIR"),
  );
  const gh = env.TRELLIS_REAL_GH || firstGh(env.PATH);
  const agent = env.SSH_AUTH_SOCK;
  return {
    ghLogin: gh === null ? null : probeGhLogin({ env: probeEnv, gh, agentDir: null }),
    hostsFile: readable(hosts) ? hosts : null,
    keychain: keychainFinding(platform),
    gitHelper: gitHelperFinding({ env, root }),
    gitHeaders: headerFinding(githubHeaders({ env, root })),
    netrc: netrcFinding({ env, home }),
    sshAgent: agent && existsSync(agent) ? agent : null,
    sshKeys: sshKeyFinding(home),
    docker: dockerFinding(env, home),
  };
}

/**
 * What this session can reach, read-only: `env` is the session's environment, `root` the
 * checkout, `platform` decides the keychain probe. Each owner finding is a string or null.
 */
export function observe({ env, root, platform = process.platform }) {
  const home = env.HOME || homedir();
  const wrapper = realOrNull(join(root, BIN_DIR, "gh"));
  return {
    claimed: env[SESSION_ENV] ?? "",
    container: CONTAINER_MARKERS.find((file) => existsSync(file)) ?? null,
    wrapperGh: wrapper !== null && realOrNull(firstGh(env.PATH) ?? "") === wrapper,
    app: appSource(env),
    commonDirInside: commonDirInside(root, env),
    tokenVars: Object.keys(env)
      .filter((name) => TOKEN_VAR.test(name) && env[name] !== "")
      .map((name) => ({ name, installation: env[name].startsWith(INSTALLATION_PREFIX) })),
    owner: observeOwnerSources({ env, root, home, platform }),
  };
}

/** The labels of the owner findings, in print order. */
const OWNER_LABELS = {
  tokenVars: "token variables other than an installation token",
  ghLogin: "stored gh login in the default config dir",
  hostsFile: "readable gh hosts.yml",
  keychain: "macOS keychain item gh:github.com",
  gitHelper: `git credential helper for ${GITHUB_URL} in git's config files`,
  gitHeaders: "git extra headers for github.com URLs in git's config files",
  netrc: "netrc entry for github.com",
  sshAgent: "ssh agent socket",
  sshKeys: "readable files in ~/.ssh that can be private keys",
  docker: "Docker daemon socket (it can mount the host's files)",
};

/** The owner findings as `[key, finding]`, the token variables first. Pure. */
function ownerFindings(observed) {
  const owned = observed.tokenVars.filter((variable) => !variable.installation);
  const tokens = owned.length > 0 ? owned.map((variable) => variable.name).join(", ") : null;
  return Object.entries({ tokenVars: tokens, ...observed.owner });
}

/** What keeps the session out of tier convention: no wrapper first, owner token variables. Pure. */
function conventionGaps(observed) {
  const gaps = [];
  if (!observed.wrapperGh) gaps.push(`gh on PATH is not the session's wrapper (${BIN_DIR}/gh)`);
  if (observed.tokenVars.some((variable) => !variable.installation)) {
    gaps.push("a token variable holds something other than an installation token");
  }
  return gaps;
}

/** What keeps the session out of tier isolated, on top of the convention gaps. Pure. */
function isolatedGaps(observed, reachable) {
  const gaps = conventionGaps(observed);
  if (observed.container === null) gaps.push("this is not a container");
  if (observed.app.kind !== "file")
    gaps.push("the App token source is not the launcher's token file");
  else if (!observed.app.readable) gaps.push("the launcher's token file is not readable");
  if (observed.app.kind === "key" && observed.app.readable) gaps.push("the App key is readable");
  if (!observed.commonDirInside) gaps.push("the git common dir lies outside the checkout");
  for (const [key] of reachable) gaps.push(`reachable: ${OWNER_LABELS[key]}`);
  return gaps;
}

function yesNo(finding) {
  return finding ? `yes (${finding})` : "no";
}

function appLine(app) {
  if (app.kind === "file")
    return `the launcher's token file ${app.path} (${app.readable ? "readable" : "not readable"}); no key`;
  if (app.kind === "key")
    return `the App key ${app.path} (${app.readable ? "readable" : "not readable"})`;
  return "none (no readable App config)";
}

/**
 * The doctor's verdict over `observed`, pure: `{ tier, claimed, reachable, code, lines }`. `tier`
 * is the highest tier the observations support; `code` is 1 when the claimed tier is higher.
 */
export function classify(observed) {
  const claimed = TIERS.includes(observed.claimed) ? observed.claimed : "none";
  const reachable = ownerFindings(observed).filter(([, finding]) => finding !== null);
  const gaps = {
    isolated: isolatedGaps(observed, reachable),
    convention: conventionGaps(observed),
  };
  const tier =
    gaps.isolated.length === 0 ? "isolated" : gaps.convention.length === 0 ? "convention" : "none";
  const lines = [
    `doctor: claimed tier: ${claimed} (${SESSION_ENV}=${JSON.stringify(observed.claimed)})`,
    `doctor: container: ${yesNo(observed.container)}`,
    `doctor: gh on PATH is the session's wrapper: ${observed.wrapperGh ? "yes" : "no"}`,
    `doctor: App token source: ${appLine(observed.app)}`,
    `doctor: git common dir inside the checkout: ${observed.commonDirInside ? "yes" : "no"}`,
    ...ownerFindings(observed).map(
      ([key, finding]) => `owner credential: ${OWNER_LABELS[key]}: ${yesNo(finding)}`,
    ),
  ];
  const code = TIERS.indexOf(claimed) > TIERS.indexOf(tier) ? 1 : 0;
  if (code === 1) {
    lines.push(`doctor: claimed tier ${claimed} does not hold: ${gaps[claimed].join("; ")}`);
  }
  const verdict = reachable.length > 0 ? "yes" : "no";
  lines.push(`doctor: tier ${tier}; owner-capable credential reachable: ${verdict}`);
  return { tier, claimed, reachable: reachable.length > 0, code, lines };
}

/** Runs the doctor: prints the lines and returns the exit code. `io.observe` replaces `observe` in tests. */
export function doctor(io) {
  const observed = (io.observe ?? observe)({ env: io.env, root: io.root });
  const verdict = classify(observed);
  io.stdout.write(`${verdict.lines.join("\n")}\n`);
  return verdict.code;
}
