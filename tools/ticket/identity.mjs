// Which GitHub identity the ticket tools act as (#125), the child environments that carry it, and
// the refusals that replace a silent fallback to the ambient login. Pure; the calls are made in
// `tools/ticket/github.mjs` with the actor of `tools/ticket/actor.mjs`.
import { appConfigPath } from "../identity/app-token.mjs";
import { POLICY_FILE } from "../lib/policy.mjs";
import { Refusal, tail } from "./github.mjs";

/** The rollback lever (#29): `TRELLIS_IDENTITY=shared` acts as the ambient login for one run. */
export const IDENTITY_ENV = "TRELLIS_IDENTITY";
/** Read-only commands that keep the ambient credentials: in CI only the workflow token exists. */
const AMBIENT_COMMANDS = new Set(["coverage"]);
/** The next step of every refusal that a broken App path causes. */
export const ROLLBACK = `roll back for this invocation with ${IDENTITY_ENV}=shared`;
/** The only remote the App's header is sent to. */
const GITHUB_URL = "https://github.com/";

function overrideRefusal(value) {
  return new Refusal(
    `${IDENTITY_ENV}=${JSON.stringify(value)} is not a valid override; only "shared" is`,
    `unset ${IDENTITY_ENV}, or set ${IDENTITY_ENV}=shared to act as the shared login for this invocation`,
  );
}

function sharedBecause(agent) {
  return agent === undefined
    ? `identity.agent is not set in ${POLICY_FILE} (default "shared")`
    : `identity.agent is "shared" in ${POLICY_FILE}`;
}

/** `identity.agent` of `policy` (undefined when absent); refuses a value it does not know. */
function knownAgent(policy) {
  const agent = policy.identity?.agent;
  if (agent === undefined || agent === "shared" || agent === "app") return agent;
  throw new Refusal(
    `identity.agent is ${JSON.stringify(agent)}; only "shared" and "app" are known`,
    `fix ${POLICY_FILE} (node packages/cli/src/bin.ts policy check names the key)`,
  );
}

/** The App identity once its config exists at the helper's path; refuses otherwise. */
function appIdentity(env, configExists) {
  const configPath = appConfigPath(env);
  if (!configExists(configPath)) {
    throw new Refusal(
      `identity.agent is "app", but there is no App config at ${configPath}`,
      `create it (owner checklist step 3 on #29), or ${ROLLBACK}`,
    );
  }
  return { kind: "app", reason: `identity.agent is "app" in ${POLICY_FILE}`, configPath };
}

/**
 * `{ kind: "app" | "shared", reason }` for `command` under `policy` and `env` (plus `configPath`
 * for `app`). `configExists(path)` tells whether the App config exists. Refuses an unknown
 * `TRELLIS_IDENTITY` or `identity.agent` value, and `app` without a config.
 */
export function selectIdentity({ policy, env, command, configExists }) {
  const override = env[IDENTITY_ENV];
  if (override !== undefined && override !== "shared") throw overrideRefusal(override);
  if (AMBIENT_COMMANDS.has(command)) {
    return {
      kind: "shared",
      reason: `${command} is read-only and keeps the ambient credentials (the workflow token in CI)`,
    };
  }
  const agent = knownAgent(policy);
  if (agent !== "app") return { kind: "shared", reason: sharedBecause(agent) };
  if (override === "shared") {
    return { kind: "shared", reason: `${IDENTITY_ENV}=shared overrides identity.agent "app"` };
  }
  return appIdentity(env, configExists);
}

/** The HTTP header git sends for an installation token: basic auth as `x-access-token`. */
export function authHeader(token) {
  const basic = Buffer.from(`x-access-token:${token}`).toString("base64");
  return `AUTHORIZATION: basic ${basic}`;
}

/** Number of `GIT_CONFIG_KEY_n` entries `env` already declares (0 when none or malformed). */
function configCount(env) {
  const count = env.GIT_CONFIG_COUNT ?? "";
  return /^\d+$/.test(count) ? Number(count) : 0;
}

/** The config scopes of the App's git entries: `base` and every origin URL, once each. */
function scopes(base, urls) {
  return [...new Set([base, ...urls])];
}

/**
 * The child environment of a git call that reaches `base` (default https://github.com/) as the
 * App: config entries appended after those `env` declares, through `GIT_CONFIG_COUNT`, never argv.
 * The credential-helper lists and the extra headers are reset (an empty value clears them) for
 * `base` and for each of `urls` (origin's URLs, which a stored entry could name more specifically
 * than `base`), so no stored login answers a 401 or rides along; then the token's header for each.
 * No prompt, no askpass program.
 */
export function appGitEnv({ env, token, base = GITHUB_URL, urls = [] }) {
  const entries = [["credential.helper", ""]];
  for (const scope of scopes(base, urls)) {
    entries.push(
      [`credential.${scope.replace(/\/$/, "")}.helper`, ""],
      [`http.${scope}.extraheader`, ""],
      [`http.${scope}.extraheader`, authHeader(token)],
    );
  }
  const offset = configCount(env);
  const added = {};
  entries.forEach(([key, value], i) => {
    added[`GIT_CONFIG_KEY_${offset + i}`] = key;
    added[`GIT_CONFIG_VALUE_${offset + i}`] = value;
  });
  const count = String(offset + entries.length);
  return { ...env, ...added, GIT_CONFIG_COUNT: count, GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "" };
}

/** The noreply address GitHub links to the bot user `{ login, id }`. */
export function botEmail({ login, id }) {
  return `${id}+${login}@users.noreply.github.com`;
}

/** Author and committer of the commits the ticket tools write as the App. */
export function botCommitEnv(bot) {
  const email = botEmail(bot);
  return {
    GIT_AUTHOR_NAME: bot.login,
    GIT_AUTHOR_EMAIL: email,
    GIT_COMMITTER_NAME: bot.login,
    GIT_COMMITTER_EMAIL: email,
  };
}

/** The App permission each `gh` call of the ticket tools needs, by its argument list. */
const GH_PERMISSIONS = [
  [/^issue (view|list)\b/, "Issues: Read"],
  [/^issue (create|edit|comment|close)\b/, "Issues: Read and write"],
  [/^label list\b/, "Issues: Read"],
  [/^label create\b/, "Issues: Read and write"],
  [/^api \S*\/issues\/\d+\/labels\b/, "Issues: Read and write"],
  [/^pr (view|list)\b/, "Pull requests: Read"],
  [/^pr (create|edit)\b/, "Pull requests: Read and write"],
  [/^pr merge\b/, "Pull requests: Read and write, Contents: Read and write"],
  [/^pr checks\b/, "Checks: Read, Commit statuses: Read"],
  [/^run view\b/, "Actions: Read"],
  [/^api \S*\/check-runs/, "Checks: Read"],
  [
    /^api \S*\/pulls\/\d+\/update-branch\b/,
    "Pull requests: Read and write, Contents: Read and write, possibly Workflows: Read and write when main changed a workflow file",
  ],
  [/^api \S*\/rules(ets)?\//, "Metadata: Read (bypass actors need Administration, never granted)"],
];

/** GitHub's answers to a call the App's installation lacks the permission for (not a rate limit). */
const GH_DENIED = /HTTP 403|Resource not accessible by integration/i;
const RATE_LIMITED = /rate limit/i;
/** GitHub's answer to a token it does not accept (expired or revoked). */
const REJECTED = /HTTP 401|Bad credentials/i;
/**
 * git's answers to a refused App: a 403 or a missing repository for a missing permission, and for
 * a token GitHub rejects a 401, which git (no helper, no prompt) reports as unreadable credentials.
 */
const GIT_DENIED =
  /The requested URL returned error: 40[34]|Permission to \S+ denied|Repository not found|refusing to allow a GitHub App/i;
const GIT_REJECTED =
  /returned error: 401|^fatal: (could not read (Username|Password)|Authentication failed)/im;
const GIT_WORKFLOWS = /refusing to allow a GitHub App to create or update workflow/i;

/** The App permission of a `gh` call, or null when the table does not know the call. */
export function ghPermission(args) {
  const call = args.join(" ");
  return GH_PERMISSIONS.find(([pattern]) => pattern.test(call))?.[1] ?? null;
}

/** The App permission a failed git call (`fetch`, `pull`, `push`) lacked, judged by its output. */
function gitPermission(args, out) {
  if (GIT_WORKFLOWS.test(out)) return "Workflows: Read and write";
  return args[0] === "push" ? "Contents: Read and write" : "Contents: Read";
}

function permissionRefusal(call, login, permission, out) {
  return new Refusal(
    `${call} as ${login} was refused by GitHub (the App needs ${permission}):\n${tail(out, 20)}`,
    `the owner grants ${permission} to the App's installation (checklist on #29), or ${ROLLBACK}; the ticket tools never retry as the ambient login`,
  );
}

function rejectedRefusal(call, login, out) {
  return new Refusal(
    `${call} as ${login} was rejected by GitHub (HTTP 401: the installation token expired or was revoked):\n${tail(out, 20)}`,
    `run the command again (it mints a new token), or ${ROLLBACK}; the ticket tools never retry as the ambient login`,
  );
}

/**
 * A refusal when the `gh` call `args` failed because GitHub refused the App (a missing permission,
 * or a token it rejects), else null. `login()` names the App; it is called only for a refusal.
 */
export function ghDenied(args, result, login) {
  if (result.code === 0) return null;
  const call = `gh ${args.slice(0, 2).join(" ")}`;
  if (REJECTED.test(result.out)) return rejectedRefusal(call, login(), result.out);
  if (!GH_DENIED.test(result.out) || RATE_LIMITED.test(result.out)) return null;
  const permission = ghPermission(args) ?? "the permission GitHub names above";
  return permissionRefusal(call, login(), permission, result.out);
}

/** A refusal when the git call `args` failed because GitHub refused the App, else null. */
export function gitDenied(args, result, login) {
  if (result.code === 0) return null;
  const call = `git ${args[0]}`;
  if (GIT_REJECTED.test(result.out)) return rejectedRefusal(call, login(), result.out);
  if (!GIT_DENIED.test(result.out)) return null;
  return permissionRefusal(call, login(), gitPermission(args, result.out), result.out);
}

/** Refuses a fetch or push URL of `origin` that the App's header would not reach. */
export function checkAppRemote(urls) {
  const other = urls.find((url) => !url.startsWith(GITHUB_URL));
  if (other === undefined) return;
  throw new Refusal(
    `identity.agent is "app", but origin uses ${JSON.stringify(other)}: the App acts over ${GITHUB_URL} only, and any other remote would use the ambient login`,
    `point origin at ${GITHUB_URL}<owner>/<repo>.git (git remote set-url origin …; no pushurl or insteadOf to SSH), or ${ROLLBACK}`,
  );
}

/**
 * The lines `start` and `ship` print about who they act as; under the App also who reads and
 * writes the tracker (`facts.tracker`: the label tracker acts as the App, the Project as the
 * ambient login).
 */
export function identityLines(command, facts) {
  if (facts.kind === "shared") return [`${command}: acting as the shared login (${facts.reason})`];
  const tracker =
    facts.tracker === "github-labels"
      ? `${command}: the tracker (issue labels) is read and written as ${facts.login}`
      : `${command}: the project board is read and written with the ambient gh login (an App cannot use a user-owned Project; #127)`;
  return [`${command}: acting as ${facts.login} (GitHub App ${facts.appId})`, tracker];
}
