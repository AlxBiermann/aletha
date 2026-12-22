// Agent session launcher (#126, #132; owner decision D2 on #29):
//   node tools/identity/agent-session.mjs [--check] [-- <harness command…>]
//   node tools/identity/agent-session.mjs --container --clone <dir> [--dry-run] [--image <tag>] -- <harness command…>
//   node tools/identity/agent-session.mjs doctor
// Tier "convention" (default): starts the harness with an environment in which plain `gh` and git
// over HTTPS act as the GitHub App and cannot fall back to the owner's stored login: a `gh`
// wrapper first on PATH that mints a fresh installation token per call (tools/identity/bin/gh), an
// empty GH_CONFIG_DIR, no token variables, git's credential helpers and extra headers reset for
// github.com and replaced by the App's helper through GIT_CONFIG_COUNT (no git config file is
// written), and the App's bot as commit author. No token is ever placed in the environment.
// It prevents accidents; it does not stop a process that runs the real gh by path, reads the
// keychain, sets its own git config or uses an SSH key. `--check` reports what is still reachable
// and which identity gh and git resolve to.
// Tier "isolated" (`--container`): the same environment inside a container that mounts only a
// standalone clone (read-write) and a token directory the launcher keeps current (read-only), so
// nothing of the owner's and not the App key is reachable (container.mjs, token-file.mjs). The
// launcher runs from a checkout the container cannot write and runs nothing from the clone. The
// container's only way out is a proxy that allows a short list of hosts (egress-proxy.mjs).
// `doctor` reports which tier a session really is in (doctor.mjs). Node builtins only.
// See docs/architecture/agent-sessions.md.
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { constants as fsConstants } from "node:fs";
import { constants, homedir } from "node:os";
import { delimiter, isAbsolute, join, sep } from "node:path";
import { loadPolicy } from "../lib/policy.mjs";
import { ROOT, run } from "../lib/sh.mjs";
import { botCommitEnv, botEmail } from "../ticket/identity.mjs";
import { CONFIG_ENV, appConfigPath, appTokenSource, execEnv, readAppConfig } from "./app-token.mjs";
import {
  CONTAINER_CONFIG,
  CONTAINER_HOME,
  IMAGE_GH,
  IMAGE_NODE,
  apiKeyNames,
  DRY_RUN,
  checkClone,
  checkHostConfig,
  containerArgs,
  containerBaseEnv,
  dockerLine,
  egressCalls,
  egressEnv,
  egressName,
  ensureImage,
  imageSource,
  startEgress,
} from "./container.mjs";
import { doctor } from "./doctor.mjs";
import {
  BIN_DIR,
  GITHUB_URL,
  SESSION_ENV,
  TIER_LINE,
  TOKEN_VAR,
  accessibleFile,
  checkReport,
  firstLine,
  githubHeaders,
  netrcFinding,
  observeOwner,
  observeSession,
  ownerVerdict,
  realOrNull,
} from "./session-check.mjs";
import { RENEW_MARGIN_MS, startTokenFile } from "./token-file.mjs";

/** The real `gh` the wrapper runs; set by the launcher only. */
const REAL_GH_ENV = "ALETHA_REAL_GH";
/** Variables the session never inherits besides the token variables. */
const DROPPED = new Set(["GIT_CONFIG_PARAMETERS", "SSH_AUTH_SOCK"]);
const API_TIMEOUT_MS = 30_000;
const USAGE =
  "usage: node tools/identity/agent-session.mjs [--check] [-- <harness command…>] | --container --clone <dir> [--dry-run] [--image <tag>] -- <harness command…> | doctor";
/** The flags without a value, and those that take one. */
const SWITCHES = new Set(["--check", "--container", "--dry-run"]);
const VALUE_FLAGS = new Set(["--image", "--clone"]);

class UsageError extends Error {}

/** The session's `gh` config dir under `home`: empty, so `gh` finds no stored login. */
export function agentConfigDir(home) {
  return join(home, ".config", "aletha", "gh-agent");
}

function shellQuote(word) {
  return `'${word.replaceAll("'", `'\\''`)}'`;
}

/** git's credential helper entry for the App: `!'<node>' '<root>/tools/identity/app-token.mjs' git-credential`. */
export function appHelper({ root, node }) {
  const script = join(root, "tools", "identity", "app-token.mjs");
  return `!${shellQuote(node)} ${shellQuote(script)} git-credential`;
}

/**
 * The session's git config entries, in order: both credential-helper lists reset (an empty value
 * empties the list), the extra headers reset for https://github.com/ and each of `headerUrls`
 * (git sends only the most specific list), then the App's helper for https://github.com.
 */
function gitEntries({ root, node, headerUrls }) {
  const entries = [
    ["credential.helper", ""],
    ["credential.https://github.com.helper", ""],
  ];
  for (const scope of new Set([GITHUB_URL, ...headerUrls])) {
    entries.push([`http.${scope}.extraheader`, ""]);
  }
  entries.push(["credential.https://github.com.helper", appHelper({ root, node })]);
  return entries;
}

/** `env` with `entries` appended after the `GIT_CONFIG_KEY_n` entries it already declares. */
function withGitConfig(env, entries) {
  const declared = /^\d+$/.test(env.GIT_CONFIG_COUNT ?? "") ? Number(env.GIT_CONFIG_COUNT) : 0;
  const added = {};
  entries.forEach(([key, value], i) => {
    added[`GIT_CONFIG_KEY_${declared + i}`] = key;
    added[`GIT_CONFIG_VALUE_${declared + i}`] = value;
  });
  return { ...env, ...added, GIT_CONFIG_COUNT: String(declared + entries.length) };
}

/** `PATH` with `bin` first, once, and without empty (current-directory) entries. */
function sessionPath(path, bin) {
  const rest = (path ?? "").split(delimiter).filter((dir) => dir !== "" && dir !== bin);
  return [bin, ...rest].join(delimiter);
}

/**
 * The session environment, pure: `env` (the launcher's) without token variables,
 * `GIT_CONFIG_PARAMETERS` and `SSH_AUTH_SOCK`; the wrapper directory of `root` first on `PATH`;
 * `gh` (the real binary) for the wrapper; an empty `GH_CONFIG_DIR` under `home`; the App config
 * path `config`; git's helpers replaced by the App's helper run with `node`, and the extra headers
 * reset for `headerUrls` (origin's URLs and every github.com URL git's config files name in an
 * extra-header key); and `identity` (`{ login, id }`, the App's bot user) as commit author and
 * committer.
 */
export function sessionEnv({ env, root, home, identity, gh, config, headerUrls, node }) {
  const kept = Object.entries(env).filter(([name]) => !TOKEN_VAR.test(name) && !DROPPED.has(name));
  const base = {
    ...Object.fromEntries(kept),
    PATH: sessionPath(env.PATH, join(root, BIN_DIR)),
    [REAL_GH_ENV]: gh,
    GH_CONFIG_DIR: agentConfigDir(home),
    [CONFIG_ENV]: config,
    [SESSION_ENV]: "convention",
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: "",
    ...botCommitEnv(identity),
  };
  return withGitConfig(base, gitEntries({ root, node, headerUrls }));
}

/**
 * The first executable `gh` on `path` outside `binDir` (directories compared after resolving
 * symlinks; another checkout's wrapper directory is skipped too). Throws when there is none.
 */
export function realGh(path, binDir) {
  const own = realOrNull(binDir);
  for (const dir of (path ?? "").split(delimiter)) {
    const real = isAbsolute(dir) ? realOrNull(dir) : null;
    if (real === null || real === own || real.endsWith(`${sep}${BIN_DIR}`)) continue;
    const file = join(dir, "gh");
    if (accessibleFile(file, fsConstants.X_OK)) return file;
  }
  throw new Error(
    `no gh on PATH outside ${binDir}; install the GitHub CLI (https://cli.github.com) and start again`,
  );
}

/** Refuses a fetch or push URL of origin that the App's helper would not answer for. */
export function checkOrigin(urls) {
  if (urls.length === 0) throw new Error("origin has no URL; add an origin remote");
  const other = urls.find((url) => !url.startsWith(GITHUB_URL));
  if (other === undefined) return;
  throw new Error(
    `origin uses ${JSON.stringify(other)}: the App acts over ${GITHUB_URL} only, and an SSH remote would push with the owner's key; ` +
      `run git remote set-url origin ${GITHUB_URL}<owner>/<repo>.git (no pushurl or insteadOf to SSH) and start again`,
  );
}

/** Every fetch and push URL of origin in `root` (`insteadOf` expanded). */
function originUrls(root, env) {
  return [[], ["--push"]].flatMap((flag) => {
    const result = run("git", ["remote", "get-url", "--all", ...flag, "origin"], {
      cwd: root,
      env,
    });
    if (result.code !== 0)
      throw new Error("git remote get-url origin failed; add an origin remote");
    return result.stdout.split("\n").filter((line) => line.trim() !== "");
  });
}

/**
 * The empty `gh` config dir: refused when it holds a stored login; created with mode 700 only
 * when `create` (a launch), so `--check` alone changes nothing.
 */
function prepareConfigDir(dir, create) {
  if (existsSync(join(dir, "hosts.yml"))) {
    throw new Error(`${dir} holds a stored gh login (hosts.yml); remove that file and start again`);
  }
  if (!create) return;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
}

/**
 * The URLs whose extra headers the session resets: origin's and every github.com URL that git's
 * config files name in an `http.<url>.extraheader` key. Refuses a netrc entry for github.com
 * (git's curl would send its login before asking the App's helper) and a config git cannot list.
 */
function headerUrls({ root, env, home, urls }) {
  const netrc = netrcFinding({ env, home });
  if (netrc !== null) {
    throw new Error(
      `${netrc} has an entry for github.com (or a default entry), which git would use instead of the App; remove that entry and start again`,
    );
  }
  const headers = githubHeaders({ env, root });
  if (headers.failed !== null) {
    throw new Error(
      `git config --get-regexp exited ${headers.failed}; the extra headers to reset are unknown`,
    );
  }
  return [...urls, ...headers.urls];
}

/**
 * The App's bot user `{ login, id, email, appId }`: `gh api users/<slug>[bot]` with the minted token in
 * that one child's environment (the real `gh`, the session's empty config dir). The token is not
 * kept.
 */
function botIdentity(minted, { env, gh, agentDir }) {
  const login = `${minted.slug}[bot]`;
  const endpoint = `users/${encodeURIComponent(login)}`;
  const childEnv = { ...execEnv(env, minted.token), GH_CONFIG_DIR: agentDir, NO_COLOR: "1" };
  const result = run(gh, ["api", endpoint, "--jq", ".id"], {
    env: childEnv,
    replaceEnv: true,
    timeout: API_TIMEOUT_MS,
  });
  const id = Number(result.stdout.trim());
  if (result.code !== 0 || !Number.isSafeInteger(id) || id <= 0) {
    throw new Error(
      `gh api ${endpoint} gave no user id, so the App's commit address is unknown: ${firstLine(result.out)}`,
    );
  }
  return { login, id, email: botEmail({ login, id }), appId: minted.appId };
}

/** The checkout, home, config path, real gh and token getter of a launch; reads the App config. */
function sessionBasics(io) {
  const root = io.root ?? ROOT;
  const home = io.env.HOME || homedir();
  const tokens = (io.tokenSource ?? ((env) => appTokenSource({ env })))(io.env);
  const gh = realGh(io.env.PATH, join(root, BIN_DIR));
  return { root, home, tokens, gh, config: appConfigPath(io.env) };
}

/**
 * Checks origin, netrc and the config dir (`create`: make it), mints once (slug and bot user),
 * and builds the environment.
 */
async function openSession(io, basics, create) {
  const { root, home, tokens, gh, config } = basics;
  const urls = originUrls(root, io.env);
  checkOrigin(urls);
  const resets = headerUrls({ root, env: io.env, home, urls });
  const agentDir = agentConfigDir(home);
  prepareConfigDir(agentDir, create);
  const identity = botIdentity(await tokens(), { env: io.env, gh, agentDir });
  const node = io.node ?? process.execPath;
  const env = sessionEnv({
    env: io.env,
    root,
    home,
    identity,
    gh,
    config,
    headerUrls: resets,
    node,
  });
  return { env, identity, helper: appHelper({ root, node }) };
}

/** The warning under `identity.agent: shared`, or null. */
function sharedWarning(policy) {
  if (policy.identity?.agent === "app") return null;
  return 'agent session: identity.agent is not "app" in .aletha/policy.json: tools/ticket.mjs board calls need the owner\'s login until #127 and #130; start agent sessions through this launcher after the cutover';
}

/**
 * `--check`: the owner findings first (printed before anything is minted), then the session's
 * identity; returns the exit code and the session. `create` makes the config dir for a launch.
 */
async function runCheck(io, basics, { policy, create }) {
  const { root, home, gh } = basics;
  const agentDir = agentConfigDir(home);
  const owner = (io.observeOwner ?? observeOwner)({ env: io.env, gh, agentDir, root, home });
  const { lines, reachable } = ownerVerdict(owner);
  io.stdout.write(`${lines.join("\n")}\n`);
  const session = await openSession(io, basics, create);
  const observed = (io.observeSession ?? observeSession)({ env: session.env, root });
  const expected = {
    repo: policy.board.repo,
    appHelper: session.helper,
    login: session.identity.login,
  };
  const report = checkReport({ reachable, session: observed, expected });
  io.stdout.write(`${report.lines.join("\n")}\n`);
  return { code: report.code, session };
}

/** Runs `command` in `env` with the terminal; resolves to its exit code. */
function launch(command, env) {
  return new Promise((resolve) => {
    const child = spawn(command[0], command.slice(1), { stdio: "inherit", env });
    const ignore = () => {};
    const forward = (signal) => child.kill(signal);
    const handlers = [
      ["SIGINT", ignore],
      ["SIGQUIT", ignore],
      ["SIGTERM", forward],
      ["SIGHUP", forward],
    ];
    for (const [signal, handler] of handlers) process.on(signal, handler);
    const done = (code) => {
      for (const [signal, handler] of handlers) process.off(signal, handler);
      resolve(code);
    };
    child.on("error", (error) => {
      process.stderr.write(`agent-session: cannot run ${command[0]} (${error.code ?? "error"})\n`);
      done(127);
    });
    child.on("exit", (code, signal) => done(code ?? 128 + (constants.signals[signal] ?? 0)));
  });
}

/** The flags before `--`: `{ check, container, "dry-run", image, clone }`. */
function parseFlags(flags) {
  const parsed = { image: null, clone: null };
  for (let i = 0; i < flags.length; i++) {
    const flag = flags[i];
    if (VALUE_FLAGS.has(flag) && i + 1 < flags.length) {
      i++;
      parsed[flag.slice(2)] = flags[i];
    } else if (SWITCHES.has(flag)) {
      parsed[flag.slice(2)] = true;
    } else {
      throw new UsageError(`unknown argument "${flag}"`);
    }
  }
  return parsed;
}

/** Refuses flag combinations that do not fit together. */
function checkArgs(args) {
  const containerOnly = [args.dryRun, args.image !== null, args.clone !== null].some(Boolean);
  if (!args.container && containerOnly)
    throw new UsageError("--dry-run, --image and --clone need --container");
  if (args.container && args.clone === null)
    throw new UsageError("--container needs --clone <dir>, the standalone clone it may write");
  if (args.container && args.check)
    throw new UsageError("--check is tier convention's; in a --container session run doctor");
  if (!args.check && args.command.length === 0)
    throw new UsageError("a harness command after -- is required");
}

function parseArgs(argv) {
  if (argv[0] === "doctor") {
    if (argv.length > 1) throw new UsageError(`doctor takes no arguments, got "${argv[1]}"`);
    return { doctor: true };
  }
  const dash = argv.indexOf("--");
  const flags = parseFlags(dash === -1 ? argv : argv.slice(0, dash));
  const args = {
    check: flags.check === true,
    container: flags.container === true,
    dryRun: flags["dry-run"] === true,
    image: flags.image,
    clone: flags.clone,
    command: dash === -1 ? [] : argv.slice(dash + 1),
  };
  checkArgs(args);
  return args;
}

/** The isolated session's environment inside the container: #126's, built for the image's paths. */
function isolatedEnv(hostEnv, clone, identity) {
  const env = sessionEnv({
    env: containerBaseEnv(hostEnv),
    root: clone,
    home: CONTAINER_HOME,
    identity,
    gh: IMAGE_GH,
    config: CONTAINER_CONFIG,
    headerUrls: [],
    node: IMAGE_NODE,
  });
  return { ...env, ...egressEnv(), [SESSION_ENV]: "isolated" };
}

/**
 * The checks every container start makes before anything is built or minted: the App config's
 * shape (the host's, with the key), and a standalone clone apart from the launcher's own checkout.
 * The launcher reads its code, policy and Dockerfile from its own checkout and runs nothing from
 * the clone on the host, not even git: the container writes there.
 */
function containerPlan(args, io) {
  const root = io.root ?? ROOT;
  checkHostConfig(readAppConfig(appConfigPath(io.env)));
  const clone = checkClone(args.clone, root, loadPolicy(root).board.repo);
  const user = io.user ?? { uid: process.getuid(), gid: process.getgid() };
  const tty = Boolean(process.stdin.isTTY);
  return { root, clone, user, tty, keyNames: apiKeyNames(io.env), command: args.command };
}

/**
 * `--container --dry-run`: the Docker calls of the network, the proxy and the session, with
 * stand-ins for what only a launch knows.
 */
function dryRun(args, io, plan) {
  const own = imageSource(plan.root).tag;
  const network = egressName(DRY_RUN.pid);
  const session = isolatedEnv(io.env, plan.clone, DRY_RUN.identity);
  const { tokenDir } = DRY_RUN;
  const image = args.image ?? own;
  const calls = [
    ...egressCalls({ ...plan, name: network, image: own }),
    containerArgs({ ...plan, image, tokenDir, network, session }),
  ];
  io.stdout.write(`${[DRY_RUN.note, ...calls.map(dockerLine)].join("\n")}\n`);
  return 0;
}

/**
 * `--container`: tier isolated (#132). Mints on the host, keeps the token file current while the
 * container runs, and removes it when the container ends; the network and the proxy that are the
 * container's way out (#354) start before it and go after it.
 */
async function containerSession(args, io) {
  const plan = containerPlan(args, io);
  if (args.dryRun) return dryRun(args, io, plan);
  const image = ensureImage(io, plan.root, args.image);
  // The proxy needs Node, which an `--image` need not have: it runs in the launcher's own image.
  const own = args.image === null ? image : ensureImage(io, plan.root, null);
  const source = io.tokenSource ?? ((env) => appTokenSource({ env, marginMs: RENEW_MARGIN_MS }));
  const tokens = source(io.env);
  const gh = realGh(io.env.PATH, join(plan.root, BIN_DIR));
  const agentDir = agentConfigDir(io.env.HOME || homedir());
  const identity = botIdentity(await tokens(), { env: io.env, gh, agentDir });
  const file = await startTokenFile({ tokens, stderr: io.stderr, parent: io.tokenParent });
  let egress = null;
  try {
    egress = startEgress(io, { ...plan, image: own });
    const session = isolatedEnv(io.env, plan.clone, identity);
    const { network } = egress;
    const argv = containerArgs({ ...plan, image, tokenDir: file.dir, network, session });
    io.stderr.write(
      `agent session: tier isolated: gh and git act as ${identity.login} (GitHub App ${identity.appId}); starting ${args.command[0]} in ${image}\n`,
    );
    return await (io.launch ?? launch)(["docker", ...argv], io.env);
  } finally {
    egress?.stop();
    file.stop();
  }
}

async function session(args, io) {
  const policy = loadPolicy(io.root ?? ROOT);
  const basics = sessionBasics(io);
  const notes = args.check ? io.stdout : io.stderr;
  notes.write(`${TIER_LINE}\n`);
  const warning = sharedWarning(policy);
  if (warning !== null) notes.write(`${warning}\n`);
  const create = args.command.length > 0;
  let opened;
  if (args.check) {
    const checked = await runCheck(io, basics, { policy, create });
    if (checked.code !== 0 || !create) return checked.code;
    opened = checked.session;
  } else {
    opened = await openSession(io, basics, create);
  }
  const { login, appId } = opened.identity;
  io.stderr.write(
    `agent session: gh and git act as ${login} (GitHub App ${appId}); starting ${args.command[0]}\n`,
  );
  return (io.launch ?? launch)(args.command, opened.env);
}

/**
 * Runs the launcher and returns its exit code. `io` holds `env`, `stdout`, `stderr` and, for
 * tests, `root`, `node`, `tokenSource(env)`, `observeOwner`, `observeSession`, `launch`, and for
 * `--container` `user`, `pid`, `docker(args)`, `dockerBuild(args, env)`, `tokenParent`; for
 * `doctor` `observe` and `probeEgress`.
 */
export async function main(argv, io) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    io.stderr.write(`agent-session: ${error.message}\n${USAGE}\n`);
    return 2;
  }
  try {
    if (args.doctor) return await doctor({ ...io, root: io.root ?? ROOT });
    if (args.container) return await containerSession(args, io);
    return await session(args, io);
  } catch (error) {
    io.stderr.write(`agent-session: ${error.message}\n`);
    return 1;
  }
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2), {
    env: process.env,
    stdout: process.stdout,
    stderr: process.stderr,
  });
}
