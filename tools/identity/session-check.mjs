// What `node tools/identity/agent-session.mjs --check` observes and how it judges it (#126): whether
// an owner-capable credential is reachable by ordinary means from a session of tier "convention",
// and which identity `gh` and git resolve to inside it. The probes run child processes and print
// nothing themselves; the verdicts are pure. No probe reads a token, a key or a keychain item, and
// no line names a credential's value: a stored `gh` login is reported by login and storage as
// `gh auth status` prints them, a git helper or header by its config scope.
import { accessSync, existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { run } from "../lib/sh.mjs";

/** The variables a GitHub token is read from (`GH_TOKEN`, `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN`, …). */
export const TOKEN_VAR = /^(GH|GITHUB)_\w*TOKEN$/;
/** The base URL the App's credential helper answers for. */
export const GITHUB_URL = "https://github.com/";
/** What a session of this tier does not stop; printed first by the launcher and by `--check`. */
export const TIER_LINE =
  "agent session: tier convention: plain gh and git act as the App; a process that runs the real gh by path with the default config dir, reads the keychain, sets its own git config or uses an SSH key still reaches the owner's login (tier isolated: --container, #132)";
/** The directory of the session's `gh` wrapper, relative to the checkout. */
export const BIN_DIR = join("tools", "identity", "bin");
/** The tier a launched session claims (`convention`, `isolated`); the doctor checks the claim. */
export const SESSION_ENV = "ALETHA_AGENT_SESSION";
const PROBE_TIMEOUT_MS = 30_000;
const LINE_LIMIT = 200;
/** A stored login in `gh auth status`: `… account <login> (<storage>)`, before gh 2.40 `as <login>`. */
const GH_ACCOUNT = /\b(?:account|as) (\S+) \(([^)\n]+)\)/;
const NOT_LOGGED_IN = /not logged in/i;
/** The URL of an `http.<url>.extraheader` key that git would match against github.com. */
const GITHUB_KEY_URL = /^https?:\/\/([^/@]*@)?github\.com(:\d+)?([/]|$)/i;
/** gh's answer to `GET /user` with an installation token. */
const INTEGRATION = /Resource not accessible by integration|HTTP 403/;
const QUIET = { NO_COLOR: "1", CLICOLOR: "0", GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1" };
const FILE_ERRORS = [
  "ERR_ACCESS_DENIED",
  "ERR_FS_EISDIR",
  "ERR_FS_FILE_TOO_LARGE",
  "ERR_STRING_TOO_LONG",
];

/** Only file failures are recoverable. The launcher prints error messages, never their causes. */
export function assertFileError(error, path) {
  if (
    error instanceof Error &&
    "code" in error &&
    ("syscall" in error ||
      FILE_ERRORS.includes(error.code) ||
      (error.code === "ERR_INVALID_ARG_VALUE" && path.includes("\0")))
  )
    return;
  throw new Error("unexpected filesystem probe failure", { cause: error });
}

/** One filesystem operation. Only a failed probe returns null (accessSync succeeds with undefined). */
export function probePath(path, operation, option) {
  try {
    return operation(path, option);
  } catch (error) {
    assertFileError(error, path);
    return null;
  }
}

export function realOrNull(path) {
  return probePath(path, realpathSync);
}

export function accessibleFile(file, mode) {
  if (probePath(file, accessSync, mode) === null) return false;
  return probePath(file, statSync)?.isFile() ?? false;
}

/** The first line of `text`, cut to `LINE_LIMIT` characters. */
export function firstLine(text) {
  const line = text.trim().split("\n")[0] ?? "";
  return line.length > LINE_LIMIT ? `${line.slice(0, LINE_LIMIT)}…` : line;
}

/** `env` without command-line git config, so a probe sees only git's config files. */
function fileConfigEnv(env) {
  const kept = Object.entries(env).filter(
    ([name]) => !/^GIT_CONFIG_(COUNT|PARAMETERS|KEY_\d+|VALUE_\d+)$/.test(name),
  );
  return { ...Object.fromEntries(kept), ...QUIET };
}

/**
 * The stored `gh` login the real `gh` reaches with the owner's config dir (the session's own
 * `agentDir` and every token variable taken away): a finding, or null when gh says it is not
 * logged in. Only the account line of `gh auth status` is read (`account <login> (<storage>)`, or
 * `as <login> (<storage>)` before gh 2.40); its token line (masked by gh) is discarded. Any other
 * answer, a timeout included, is reported as unrecognised, never as no.
 */
export function probeGhLogin({ env, gh, agentDir }) {
  const kept = Object.entries(env).filter(([name]) => !TOKEN_VAR.test(name));
  const probeEnv = { ...Object.fromEntries(kept), ...QUIET };
  if (probeEnv.GH_CONFIG_DIR === agentDir) delete probeEnv.GH_CONFIG_DIR;
  const args = ["auth", "status", "--hostname", "github.com"];
  const result = run(gh, args, { env: probeEnv, replaceEnv: true, timeout: PROBE_TIMEOUT_MS });
  const match = GH_ACCOUNT.exec(result.out);
  if (match !== null) return `${match[1]}, ${match[2]}; the real gh reaches it`;
  if (result.code === 1 && NOT_LOGGED_IN.test(result.out)) return null;
  return `unrecognised: gh auth status exited ${result.code}`;
}

/** git's effective `credential.helper` for https://github.com/ in git's config files: a finding or null. */
export function gitHelperFinding({ env, root }) {
  const args = ["config", "--show-scope", "--get-urlmatch", "credential.helper", GITHUB_URL];
  const result = run("git", args, { cwd: root, env: fileConfigEnv(env), replaceEnv: true });
  if (result.code !== 0 && result.code !== 1) return `unknown: git exited ${result.code}`;
  const [scope = "", value = ""] = result.stdout.replace(/\n$/, "").split("\t");
  return result.code === 0 && value.trim() !== "" ? `${scope} config; reset inside` : null;
}

/**
 * The `http.<url>.extraheader` keys of git's config files whose URL is on github.com, by name
 * only (values are never read): `{ urls, scopes, failed }`, `failed` being git's exit code when
 * it could not list them. The session resets each of these URLs.
 */
export function githubHeaders({ env, root }) {
  const args = [
    "config",
    "--show-scope",
    "--name-only",
    "--get-regexp",
    "^http\\..+\\.extraheader$",
  ];
  const result = run("git", args, { cwd: root, env: fileConfigEnv(env), replaceEnv: true });
  const failed = result.code === 0 || result.code === 1 ? null : result.code;
  const found = result.stdout
    .split("\n")
    .map((line) => line.split("\t"))
    .map(([scope, key = ""]) => ({ scope, url: key.slice("http.".length, -".extraheader".length) }))
    .filter(({ url }) => GITHUB_KEY_URL.test(url));
  return {
    urls: [...new Set(found.map(({ url }) => url))],
    scopes: [...new Set(found.map(({ scope }) => scope))],
    failed,
  };
}

export function headerFinding({ urls, scopes, failed }) {
  if (failed !== null) return `unknown: git exited ${failed}`;
  return urls.length > 0 ? `${urls.length} in ${scopes.join(", ")} config; reset inside` : null;
}

/**
 * The netrc file with an entry git's curl would use for github.com (`machine github.com` or
 * `default`): `$NETRC`, `<home>/.netrc` or `<home>/_netrc`; null when none. The file is parsed for
 * those two tokens only and never printed.
 */
export function netrcFinding({ env, home }) {
  const files = [env.NETRC, join(home, ".netrc"), join(home, "_netrc")].filter(Boolean);
  return (
    files.find(
      (file) =>
        existsSync(file) && netrcNamesGithub(probePath(file, readFileSync, "utf8") ?? "default"),
    ) ?? null
  );
}

/** True when netrc `text` has a `default` entry or a `machine github.com` entry. Pure. */
export function netrcNamesGithub(text) {
  const words = text.split(/\s+/);
  return words.some(
    (word, i) =>
      word === "default" || (word === "machine" && words[i + 1]?.toLowerCase() === "github.com"),
  );
}

/**
 * What the owner's environment `env` holds that can act as him on GitHub, each a finding or null:
 * a stored `gh` login, a git credential helper or extra headers for github.com in git's config
 * files, a netrc entry for github.com, an SSH agent socket, and token variables (names only).
 */
export function observeOwner({ env, gh, agentDir, root, home }) {
  return {
    ghLogin: probeGhLogin({ env, gh, agentDir }),
    gitHelper: gitHelperFinding({ env, root }),
    gitHeaders: headerFinding(githubHeaders({ env, root })),
    netrc: netrcFinding({ env, home }),
    sshAgent: Boolean(env.SSH_AUTH_SOCK) && existsSync(env.SSH_AUTH_SOCK),
    tokenVars: Object.keys(env).filter((name) => TOKEN_VAR.test(name) && env[name] !== ""),
  };
}

function yesNo(finding) {
  return finding ? `yes (${finding})` : "no";
}

/** The `owner credential:` lines and whether any of them is reachable. Pure. */
export function ownerVerdict(owner) {
  const { ghLogin, gitHelper, gitHeaders, netrc, sshAgent, tokenVars } = owner;
  const ssh = sshAgent
    ? "SSH_AUTH_SOCK is removed inside, the socket stays on disk; key files under ~/.ssh are not inspected"
    : null;
  const tokens = tokenVars.length > 0 ? `${tokenVars.join(", ")}; removed inside` : null;
  const lines = [
    `stored gh login outside the session: ${yesNo(ghLogin)}`,
    `git credential helper for ${GITHUB_URL} outside the session: ${yesNo(gitHelper)}`,
    `git extra headers for github.com URLs outside the session: ${yesNo(gitHeaders)}`,
    `netrc entry for github.com: ${yesNo(netrc && `${netrc}; the launcher refuses to start`)}`,
    `ssh agent socket: ${yesNo(ssh)}`,
    `token variables in the launcher's environment: ${yesNo(tokens)}`,
  ].map((line) => `owner credential: ${line}`);
  const found = [ghLogin, gitHelper, gitHeaders, netrc, ssh, tokens];
  return { lines, reachable: found.some((finding) => finding !== null) };
}

/**
 * What `gh` and git resolve to inside the session `env`: `gh api /user` and
 * `gh api /installation/repositories` through the session's `PATH`, git's effective credential
 * helper for https://github.com/, and `git ls-remote origin HEAD` in `root`.
 */
export function observeSession({ env, root }) {
  const opts = { cwd: root, env, replaceEnv: true, timeout: PROBE_TIMEOUT_MS };
  const helperArgs = ["config", "--get-urlmatch", "credential.helper", GITHUB_URL];
  return {
    user: run("gh", ["api", "user", "--jq", ".login"], opts),
    repos: run(
      "gh",
      ["api", "installation/repositories", "--jq", ".repositories[].full_name"],
      opts,
    ),
    helper: run("git", helperArgs, opts).stdout.trim(),
    lsRemote: run("git", ["ls-remote", "--exit-code", "origin", "HEAD"], opts),
  };
}

/** The first failed step of the session observations, as a message, or null. Pure. */
function sessionFailure({ user, repos, helper, lsRemote }, { repo, appHelper }) {
  if (user.code === 0) {
    return `gh in the session acts as the user "${firstLine(user.stdout)}", not as the App`;
  }
  if (!INTEGRATION.test(user.out)) return `gh api /user: ${firstLine(user.out)}`;
  if (repos.code !== 0) return `gh api /installation/repositories: ${firstLine(repos.out)}`;
  const listed = repos.stdout.split("\n").filter((line) => line.trim() !== "");
  if (listed.length !== 1 || listed[0] !== repo) {
    return `gh api /installation/repositories lists [${listed.join(", ")}], expected exactly ${repo}`;
  }
  if (helper !== appHelper) {
    return `git's credential helper for ${GITHUB_URL} in the session is not the App's`;
  }
  if (lsRemote.code !== 0) return `git ls-remote origin HEAD: ${firstLine(lsRemote.out)}`;
  return null;
}

/**
 * The session part of the `--check` report: `{ code, lines }`. `expected` holds `repo` (policy
 * `board.repo`), `appHelper` (the session's helper value) and `login` (the App's bot login);
 * `reachable` is `ownerVerdict`'s. Exit 1 names the first failed step; a reachable owner
 * credential only reports, it does not fail the check (tier convention allows it). Pure.
 */
export function checkReport({ reachable, session, expected }) {
  const failure = sessionFailure(session, expected);
  if (failure !== null) return { code: 1, lines: [`agent session: ${failure}`] };
  return {
    code: 0,
    lines: [
      `session: gh api /user refused as an integration; the installation lists exactly ${expected.repo}`,
      `session: git's effective credential helper for ${GITHUB_URL} is the App's (the helper lists are reset before it); git ls-remote origin HEAD ok`,
      `agent session ok: ${expected.login}; gh and git act as the App; tier convention; owner-capable credential reachable: ${reachable ? "yes" : "no"}`,
    ],
  };
}
