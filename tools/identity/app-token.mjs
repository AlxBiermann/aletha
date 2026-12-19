// Short-lived installation tokens of the Aletha agent GitHub App (#29), from Node builtins only.
// Usage: node tools/identity/app-token.mjs check | exec -- <cmd> [args…] | git-credential <op>
//
// The App's private key stays in a file outside the repository (config at $ALETHA_APP_CONFIG,
// default ~/.config/aletha/agent-app.json). Neither the key, the App JWT nor a minted token is
// printed, written to disk or put into an error message: `check` prints metadata, `exec` hands the
// token only to its child's environment, `git-credential` answers git on a pipe, and
// `appTokenSource` hands it to the ticket tools in memory (#125, `sync-token.mjs`). Messages name
// the endpoint and status of a failed request, never a credential. See
// docs/architecture/agent-identity.md.
import { spawnSync } from "node:child_process";
import { createPrivateKey, sign } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { constants, homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { loadPolicy } from "../lib/policy.mjs";
import { ROOT } from "../lib/sh.mjs";
import { assertFileError, probePath } from "./session-check.mjs";
import { fileTokenSource } from "./token-file.mjs";

/** Environment variable naming the App config file; proofs get a path that cannot exist. */
export const CONFIG_ENV = "ALETHA_APP_CONFIG";
const DEFAULT_CONFIG = join(homedir(), ".config", "aletha", "agent-app.json");
const CONFIG_KEYS = ["appId", "privateKeyFile", "tokenFile", "installationId"];
const USAGE =
  "usage: node tools/identity/app-token.mjs check | exec -- <cmd> [args…] | git-credential <op>";

const API = "https://api.github.com";
const API_TIMEOUT_MS = 30_000;
/** GitHub accepts App JWTs for at most 10 minutes; `iat` is backdated against clock drift. */
const JWT_BACKDATE_S = 60;
const JWT_LIFETIME_S = 540;
/** A cached installation token is replaced once fewer than this many milliseconds remain. */
const REFRESH_MARGIN_MS = 10 * 60 * 1000;
/** Longest GitHub error message an error of ours quotes. */
const MESSAGE_LIMIT = 200;
/** The variables gh and Actions read a GitHub token from; `exec` sets only `GH_TOKEN`. */
export const GITHUB_TOKEN_VARS = [
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "GH_ENTERPRISE_TOKEN",
  "GITHUB_ENTERPRISE_TOKEN",
];

class UsageError extends Error {}

/** An unreadable or invalid App config is an absent source for the tier doctor. */
export class AppConfigError extends Error {}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isPositiveInteger(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function configError(key, problem) {
  return new AppConfigError(`App config: "${key}" ${problem}`);
}

/** An absolute path, or absent; the value is never echoed. */
function optionalPath(value) {
  return value === undefined || (typeof value === "string" && isAbsolute(value))
    ? null
    : "must be an absolute path (no ~)";
}

/** Field checks of the config; each returns a problem or null. Values are never echoed. */
const CONFIG_FIELDS = {
  appId: (value) => (isPositiveInteger(value) ? null : "must be a positive integer"),
  privateKeyFile: optionalPath,
  tokenFile: optionalPath,
  installationId: (value) =>
    value === undefined || isPositiveInteger(value) ? null : "must be a positive integer when set",
};

/**
 * Parses the App config text `{ appId, privateKeyFile | tokenFile, installationId? }`: exactly one
 * token source, the App's key (signed here) or the token file an isolated session's launcher keeps
 * current (#132, `token-file.mjs`). Throws naming the key path; unknown keys are refused. Pure.
 */
export function parseAppConfig(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) throw configError("(root)", "must be valid JSON");
    throw new Error("unexpected App config parse failure", { cause: error });
  }
  if (!isObject(value)) throw configError("(root)", "must be a JSON object");
  const unknown = Object.keys(value).find((key) => !CONFIG_KEYS.includes(key));
  if (unknown !== undefined) {
    throw configError(unknown, `is not a known key; allowed: ${CONFIG_KEYS.join(", ")}`);
  }
  for (const [key, check] of Object.entries(CONFIG_FIELDS)) {
    const problem = check(value[key]);
    if (problem !== null) throw configError(key, problem);
  }
  if ((value.privateKeyFile === undefined) === (value.tokenFile === undefined)) {
    throw configError("privateKeyFile", 'or "tokenFile" is required, exactly one of them');
  }
  const present = CONFIG_KEYS.filter((key) => value[key] !== undefined);
  return Object.fromEntries(present.map((key) => [key, value[key]]));
}

/** Reads and parses the config at `path`; a missing file names the path and nothing else. */
export function readAppConfig(path) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    assertFileError(error, path);
    if (error.code === "ENOENT" || error.code === "ENOTDIR") {
      throw new AppConfigError(
        `no App config at ${path}; see docs/architecture/agent-identity.md`,
        {
          cause: error,
        },
      );
    }
    throw new AppConfigError(`cannot read the App config at ${path} (${error.code ?? "error"})`, {
      cause: error,
    });
  }
  return parseAppConfig(text);
}

/** `path` with every existing ancestor resolved through symlinks. */
function realish(path) {
  const real = probePath(path, realpathSync.native);
  if (real !== null) return real;
  const parent = dirname(path);
  return parent === path ? path : join(realish(parent), basename(path));
}

/** `file` relative to `root` when it lies inside it (symlinks resolved), otherwise null. */
function insideRoot(file, root) {
  const rel = relative(realish(root), realish(resolve(file)));
  if (rel === "") return ".";
  return rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel) ? null : rel;
}

/** A private KeyObject from PEM bytes; the bytes are zeroed and never part of a message. */
function parseKey(bytes) {
  let key;
  try {
    key = createPrivateKey({ key: bytes, format: "pem" });
  } catch {
    throw new Error("privateKeyFile is not an unencrypted PEM private key (PKCS#1 or PKCS#8)");
  } finally {
    bytes.fill(0);
  }
  if (key.asymmetricKeyType !== "rsa") {
    throw new Error("privateKeyFile is not an RSA key; GitHub App keys are RSA");
  }
  return key;
}

/**
 * The App's private key from `file`: refused before it is read when it lies inside `root`, and
 * after `stat` when it is not a regular file or group or others have any access to it.
 */
export function readPrivateKey(file, root = ROOT) {
  const inside = insideRoot(file, root);
  if (inside !== null) {
    throw new Error(
      `privateKeyFile is inside the repository (${inside}); move it outside, e.g. ~/.config/aletha/`,
    );
  }
  let stat;
  try {
    stat = statSync(file);
  } catch (error) {
    throw new Error(`privateKeyFile ${file}: cannot stat (${error.code ?? "error"})`, {
      cause: error,
    });
  }
  if (!stat.isFile()) throw new Error(`privateKeyFile ${file} is not a regular file`);
  if ((stat.mode & 0o077) !== 0) {
    const mode = (stat.mode & 0o777).toString(8).padStart(4, "0");
    throw new Error(
      `privateKeyFile ${file} is readable by group or others (mode ${mode}); run chmod 600 on it`,
    );
  }
  return parseKey(readFileSync(file));
}

function base64url(text) {
  return Buffer.from(text).toString("base64url");
}

/**
 * The App JWT (RS256) for `appId`, valid from `now - 60` to `now + 540` (seconds since the epoch).
 * Source: https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-json-web-token-jwt-for-a-github-app
 */
export function appJwt({ appId, key, now }) {
  if (!Number.isSafeInteger(now)) throw new Error("appJwt: now must be whole seconds");
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = { iat: now - JWT_BACKDATE_S, exp: now + JWT_LIFETIME_S, iss: appId };
  const input = `${header}.${base64url(JSON.stringify(claims))}`;
  return `${input}.${sign("sha256", Buffer.from(input), key).toString("base64url")}`;
}

/** An empty or malformed response leaves the HTTP status to explain the failure. */
function responseJson(text) {
  if (text === "") return null;
  try {
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

/** The default HTTP function: `fetch`, answering `{ status, json }` (`json` null if none). */
async function fetchJson({ method, url, headers, body }) {
  const signal = AbortSignal.timeout(API_TIMEOUT_MS);
  const response = await fetch(url, { method, headers, body, signal });
  const text = await response.text();
  return { status: response.status, json: responseJson(text) };
}

/** GitHub's error message in parentheses, unless it is long or quotes the credential. */
function githubMessage(json, jwt) {
  const message = isObject(json) && typeof json.message === "string" ? json.message : "";
  if (message === "" || message.length > MESSAGE_LIMIT || message.includes(jwt)) return "";
  return /gh[a-z]_|PRIVATE KEY/.test(message) ? "" : ` (${message})`;
}

/** The request of one API call with the App JWT. */
function apiRequest({ jwt, method, path, body }) {
  const headers = {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${jwt}`,
    "User-Agent": "aletha-app-token",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (body === undefined) return { method, url: `${API}${path}`, headers };
  headers["Content-Type"] = "application/json";
  return { method, url: `${API}${path}`, headers, body: JSON.stringify(body) };
}

/** Why a request failed: a code or error name, never a message that could quote the request. */
function failureCode(error) {
  return error?.cause?.code ?? error?.name ?? "error";
}

/** One API call with the App JWT. Errors name `<METHOD> <path>` and the status, never the JWT. */
async function call(http, options) {
  const endpoint = `${options.method} ${options.path}`;
  let response;
  try {
    response = await http(apiRequest(options));
  } catch (error) {
    throw new Error(`${endpoint}: request failed (${failureCode(error)})`, { cause: error });
  }
  const { status, json } = response;
  if (status < 200 || status > 299) {
    throw new Error(`${endpoint}: HTTP ${status}${githubMessage(json, options.jwt)}`);
  }
  if (!isObject(json)) throw new Error(`${endpoint}: HTTP ${status} without a JSON object`);
  return json;
}

/**
 * The installation id, after checking it is the `configured` one (if set), belongs to `owner`
 * (the account of `board.repo`, compared case-insensitively) and is limited to selected
 * repositories.
 */
function checkedInstallation(installation, endpoint, { configured, owner }) {
  const { id, account, repository_selection: selection } = installation;
  if (!isPositiveInteger(id)) throw new Error(`${endpoint}: response without an id`);
  if (configured !== undefined && id !== configured) {
    throw new Error(`${endpoint}: installation ${id}, config says ${configured}`);
  }
  const login = isObject(account) && typeof account.login === "string" ? account.login : "";
  if (login.toLowerCase() !== owner.toLowerCase()) {
    throw new Error(`${endpoint}: installation ${id} belongs to "${login}", not to "${owner}"`);
  }
  if (selection !== "selected") {
    throw new Error(
      `installation ${id} has repository_selection ${JSON.stringify(selection)}, not ` +
        `"selected"; limit the App's installation to selected repositories`,
    );
  }
  return id;
}

/** `{ token, expiresAt }` (ms) from an access-token response; the token is never echoed. */
function accessToken(json, endpoint) {
  const expiresAt = Date.parse(json.expires_at);
  if (typeof json.token !== "string" || json.token === "") {
    throw new Error(`${endpoint}: response without a token`);
  }
  if (!Number.isFinite(expiresAt)) throw new Error(`${endpoint}: response without expires_at`);
  return { token: json.token, expiresAt };
}

/**
 * Mints an installation token narrowed to `repo` (`owner/name`): App JWT, installation of the repo
 * (or the configured one), App slug, then `POST /app/installations/{id}/access_tokens`. `now` is
 * seconds since the epoch; `http` is injectable (default `fetch`). Returns
 * `{ token, expiresAt, slug, installationId, repo }`. Source of the 1-hour lifetime:
 * https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/authenticating-as-a-github-app-installation
 */
export async function mintToken({ config, key, repo, now, http = fetchJson }) {
  const jwt = appJwt({ appId: config.appId, key, now });
  const configured = config.installationId;
  const lookup =
    configured === undefined ? `/repos/${repo}/installation` : `/app/installations/${configured}`;
  const installation = await call(http, { jwt, method: "GET", path: lookup });
  const owner = repo.slice(0, repo.indexOf("/"));
  const id = checkedInstallation(installation, `GET ${lookup}`, { configured, owner });
  const app = await call(http, { jwt, method: "GET", path: "/app" });
  if (typeof app.slug !== "string" || app.slug === "") {
    throw new Error("GET /app: response without a slug");
  }
  const path = `/app/installations/${id}/access_tokens`;
  const body = { repositories: [repo.slice(owner.length + 1)] };
  const json = await call(http, { jwt, method: "POST", path, body });
  return { ...accessToken(json, `POST ${path}`), slug: app.slug, installationId: id, repo };
}

/**
 * A token getter with an in-memory cache: `mint(nowSeconds)` runs on the first call and again once
 * fewer than `marginMs` (default 10 minutes) remain before `expiresAt`, so a long `ship` keeps a
 * valid token. Nothing is written to disk; concurrent calls share one mint.
 */
export function tokenSource({ mint, clock = Date.now, marginMs = REFRESH_MARGIN_MS }) {
  let current = null;
  let pending = null;
  return async function token() {
    if (current !== null && current.expiresAt - clock() >= marginMs) return current;
    pending ??= Promise.resolve(mint(Math.floor(clock() / 1000))).finally(() => {
      pending = null;
    });
    current = await pending;
    return current;
  };
}

/** The App config path: `$ALETHA_APP_CONFIG`, else `~/.config/aletha/agent-app.json`. */
export function appConfigPath(env) {
  return env[CONFIG_ENV] || DEFAULT_CONFIG;
}

/**
 * The token getter of this checkout (`tokenSource`, refreshed `marginMs` before expiry): config,
 * key and `policy.board.repo`. Each value also carries the config's `appId`. The only code that
 * reads the App's private key. A config with `tokenFile` (inside an isolated session, #132) reads
 * the token the launcher keeps current instead and never needs a key.
 */
export function appTokenSource({ env, http, marginMs }) {
  const config = readAppConfig(appConfigPath(env));
  if (config.tokenFile !== undefined) {
    return fileTokenSource({ file: config.tokenFile, marginMs: marginMs ?? REFRESH_MARGIN_MS });
  }
  const key = readPrivateKey(config.privateKeyFile);
  const repo = loadPolicy(ROOT).board.repo;
  const mint = async (now) => ({
    ...(await mintToken({ config, key, repo, now, http })),
    appId: config.appId,
  });
  return tokenSource({ mint, marginMs });
}

async function cmdCheck(args, io) {
  if (args.length > 0) throw new UsageError(`check takes no arguments, got "${args[0]}"`);
  const minted = await appTokenSource(io)();
  const expires = new Date(minted.expiresAt).toISOString();
  io.stdout.write(
    `app token ok: ${minted.slug}[bot], installation ${minted.installationId}, ` +
      `repository ${minted.repo} (selected), expires ${expires}\n`,
  );
  return 0;
}

/**
 * The child environment of `exec` and of the ticket tools' `gh` under `app` (#125): the App token
 * as `GH_TOKEN`, no other GitHub token.
 */
export function execEnv(env, token) {
  const kept = Object.entries(env).filter(([name]) => !GITHUB_TOKEN_VARS.includes(name));
  return { ...Object.fromEntries(kept), GH_TOKEN: token };
}

async function cmdExec(args, io) {
  if (args[0] !== "--" || args.length < 2) throw new UsageError("exec needs -- <cmd> [args…]");
  const minted = await appTokenSource(io)();
  const child = spawnSync(args[1], args.slice(2), {
    stdio: "inherit",
    env: execEnv(io.env, minted.token),
  });
  if (child.error) throw new Error(`exec: cannot run ${args[1]} (${child.error.code ?? "error"})`);
  return child.status ?? 128 + (constants.signals[child.signal] ?? 0);
}

/** The attributes of a git credential request (`key=value` lines up to a blank line). Pure. */
function parseCredentialRequest(text) {
  const attributes = {};
  for (const line of text.split("\n")) {
    const trimmed = line.replace(/\r$/, "");
    if (trimmed === "") break;
    const eq = trimmed.indexOf("=");
    if (eq > 0) attributes[trimmed.slice(0, eq)] = trimmed.slice(eq + 1);
  }
  return attributes;
}

/** True only for `get` of an HTTPS credential for github.com. */
function answersCredential(operation, attributes) {
  return operation === "get" && attributes.protocol === "https" && attributes.host === "github.com";
}

/** A git credential helper: answers `get` for https://github.com, prints nothing otherwise. */
async function cmdCredential(args, io) {
  if (args.length !== 1) throw new UsageError("git-credential needs one operation (get, …)");
  if (!answersCredential(args[0], parseCredentialRequest(io.stdin()))) return 0;
  if (io.stdout.isTTY) throw new Error("git-credential answers git on a pipe, never a terminal");
  const minted = await appTokenSource(io)();
  io.stdout.write(`username=x-access-token\npassword=${minted.token}\n`);
  return 0;
}

const COMMANDS = { check: cmdCheck, exec: cmdExec, "git-credential": cmdCredential };

/**
 * Runs one subcommand and returns its exit code. `io` holds `env`, `http`, `stdin()` (text) and
 * the `stdout` and `stderr` streams. Errors print their message, never a credential.
 */
export async function main(argv, io) {
  const [name = "", ...args] = argv;
  if (!Object.hasOwn(COMMANDS, name)) {
    io.stderr.write(`${USAGE}\n`);
    return 2;
  }
  try {
    return await COMMANDS[name](args, io);
  } catch (error) {
    const usage = error instanceof UsageError;
    io.stderr.write(`app-token: ${error.message}\n${usage ? `${USAGE}\n` : ""}`);
    return usage ? 2 : 1;
  }
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2), {
    env: process.env,
    http: fetchJson,
    stdin: () => readFileSync(0, "utf8"),
    stdout: process.stdout,
    stderr: process.stderr,
  });
}
