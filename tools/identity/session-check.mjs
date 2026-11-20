// What `node tools/identity/agent-session.mjs --check` observes and how it judges it (#126): whether
// an owner-capable credential is reachable by ordinary means from a session of tier "convention",
// and which identity `gh` and git resolve to inside it. The probes run child processes and print
// nothing themselves; the verdicts are pure. No probe reads a token, a key or a keychain item, and
// no line names a credential's value: a stored `gh` login is reported by login and storage as
// `gh auth status` prints them, a git helper or header by its config scope.
import { existsSync } from "node:fs";
import { run } from "../lib/sh.mjs";

/** The variables a GitHub token is read from (`GH_TOKEN`, `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN`, …). */
export const TOKEN_VAR = /^(GH|GITHUB)_\w*TOKEN$/;
/** The base URL the App's credential helper answers for. */
export const GITHUB_URL = "https://github.com/";
/** What a session of this tier does not stop; printed first by the launcher and by `--check`. */
export const TIER_LINE =
  "agent session: tier convention: plain gh and git act as the App; a process that runs the real gh by path with the default config dir, reads the keychain, sets its own git config or uses an SSH key still reaches the owner's login (tier isolated: #132)";
const PROBE_TIMEOUT_MS = 30_000;
const LINE_LIMIT = 200;
/** A stored login in `gh auth status`: `… account <login> (<storage>)`. */
const GH_ACCOUNT = /account (\S+) \(([^)\n]+)\)/;
/** gh's answer to `GET /user` with an installation token. */
const INTEGRATION = /Resource not accessible by integration|HTTP 403/;
const QUIET = { NO_COLOR: "1", CLICOLOR: "0", GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1" };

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
 * `agentDir` and every token variable taken away): `{ login, storage }` or null. Only the account
 * line of `gh auth status` is read; its token line (masked by gh) is discarded.
 */
export function probeGhLogin({ env, gh, agentDir }) {
  const kept = Object.entries(env).filter(([name]) => !TOKEN_VAR.test(name));
  const probeEnv = { ...Object.fromEntries(kept), ...QUIET };
  if (probeEnv.GH_CONFIG_DIR === agentDir) delete probeEnv.GH_CONFIG_DIR;
  const args = ["auth", "status", "--hostname", "github.com"];
  const result = run(gh, args, { env: probeEnv, replaceEnv: true, timeout: PROBE_TIMEOUT_MS });
  const match = GH_ACCOUNT.exec(result.out);
  return match === null ? null : { login: match[1], storage: match[2] };
}

/** The config scope of git's effective `key` for https://github.com/ outside the session, or null. */
function gitScope({ env, root, key }) {
  const args = ["config", "--show-scope", "--get-urlmatch", key, GITHUB_URL];
  const result = run("git", args, { cwd: root, env: fileConfigEnv(env), replaceEnv: true });
  const [scope = "", value = ""] = result.stdout.replace(/\n$/, "").split("\t");
  return result.code === 0 && value.trim() !== "" ? scope : null;
}

/**
 * What the owner's environment `env` holds that can act as him on GitHub: a stored `gh` login, a
 * git credential helper or extra header for https://github.com/ in git's config files, an SSH
 * agent socket, and token variables (names only).
 */
export function observeOwner({ env, gh, agentDir, root }) {
  return {
    ghLogin: probeGhLogin({ env, gh, agentDir }),
    gitHelper: gitScope({ env, root, key: "credential.helper" }),
    gitHeader: gitScope({ env, root, key: "http.extraheader" }),
    sshAgent: Boolean(env.SSH_AUTH_SOCK) && existsSync(env.SSH_AUTH_SOCK),
    tokenVars: Object.keys(env).filter((name) => TOKEN_VAR.test(name) && env[name] !== ""),
  };
}

function yesNo(value, detail) {
  return value ? `yes (${detail})` : "no";
}

/** The `owner credential:` lines and whether any of them is reachable. Pure. */
export function ownerVerdict(owner) {
  const { ghLogin, gitHelper, gitHeader, sshAgent, tokenVars } = owner;
  const login = ghLogin && `${ghLogin.login}, ${ghLogin.storage}; the real gh reaches it`;
  const lines = [
    `stored gh login outside the session: ${yesNo(ghLogin, login)}`,
    `git credential helper for ${GITHUB_URL} outside the session: ${yesNo(gitHelper, `${gitHelper} config; reset inside`)}`,
    `git extra header for ${GITHUB_URL} outside the session: ${yesNo(gitHeader, `${gitHeader} config; reset inside`)}`,
    `ssh agent socket: ${yesNo(sshAgent, "SSH_AUTH_SOCK is removed inside, the socket stays on disk; key files under ~/.ssh are not inspected")}`,
    `token variables in the launcher's environment: ${tokenVars.length > 0 ? `${tokenVars.join(", ")} (removed inside)` : "none"}`,
  ].map((line) => `owner credential: ${line}`);
  const reachable = Boolean(ghLogin || gitHelper || gitHeader || sshAgent || tokenVars.length);
  return { lines, reachable };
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
