// The GitHub App actor of the ticket tools (#125): its installation token (minted by
// `tools/identity/app-token.mjs` in a worker thread, see `tools/identity/sync-token.mjs`), its bot
// user, and the child environments of `gh` and git that carry them. `tools/ticket/github.mjs` asks
// it for every call; under `shared` there is no actor and every call runs as before.
import { existsSync } from "node:fs";
import { CONFIG_ENV, execEnv } from "../identity/app-token.mjs";
import { syncTokenSource } from "../identity/sync-token.mjs";
import { run } from "../lib/sh.mjs";
import { APP_CHECK, MintRefusal, Refusal, actingAs, ghJson } from "./github.mjs";
import {
  ROLLBACK,
  appGitEnv,
  authHeader,
  botCommitEnv,
  botEmail,
  checkAppRemote,
  ghDenied,
  gitDenied,
  identityLines,
  selectIdentity,
} from "./identity.mjs";
import { adapterName } from "./tracker/index.mjs";
import { MERGE_TIMEOUT_MS } from "./wait.mjs";

const TOKEN_MODULE = new URL("../identity/app-token.mjs", import.meta.url).href;
/**
 * A token handed to a child must outlive it: the longest call (`gh pr checks --watch`) runs up to
 * `MERGE_TIMEOUT_MS`, so the source mints anew once fewer than that plus 5 minutes remain.
 */
export const TOKEN_MARGIN_MS = MERGE_TIMEOUT_MS + 5 * 60 * 1000;

/** The options of the default token getter for the config at `configPath`. */
export function tokenOptions(configPath) {
  return { env: { [CONFIG_ENV]: configPath }, marginMs: TOKEN_MARGIN_MS };
}

/** The default token getter: the helper's `appTokenSource` for the config at `configPath`. */
function defaultTokens(configPath) {
  return syncTokenSource({
    module: TOKEN_MODULE,
    exportName: "appTokenSource",
    options: tokenOptions(configPath),
  });
}

/** Every fetch and push URL of `origin` (`insteadOf` expanded, all `pushurl`s). */
function originUrls(env) {
  return [[], ["--push"]].flatMap((flag) => {
    const args = ["remote", "get-url", "--all", ...flag, "origin"];
    const result = run("git", args, { env, replaceEnv: true });
    if (result.code !== 0)
      throw new Refusal(`git ${args.join(" ")} failed`, "add an origin remote");
    return result.stdout.split("\n").filter((line) => line.trim() !== "");
  });
}

/**
 * Refuses when the App's header is not the one git would send to `urls`: a stored
 * `http.<url>.extraheader` git ranks above the App's entries, or one added after them (for example
 * through `GIT_CONFIG_PARAMETERS`). The values are compared, never printed.
 */
function checkHeaderWins(urls, gitEnv, token) {
  for (const url of urls) {
    const args = ["config", "--get-urlmatch", "http.extraheader", url];
    const shown = run("git", args, { env: gitEnv, replaceEnv: true }).stdout.trim();
    if (shown === authHeader(token)) continue;
    throw new Refusal(
      `another http.extraheader would go to ${url} instead of the App's (git config --show-origin --name-only --get-regexp '^http\\..*\\.extraheader$' lists where; GIT_CONFIG_PARAMETERS can hold one too)`,
      `remove that entry, or ${ROLLBACK}`,
    );
  }
}

/** The bot user `{ kind, login, appId, id, email }` of the App with `slug` (`GET /users/…`). */
function lookupBot(slug, appId) {
  const login = `${slug}[bot]`;
  const { id } = ghJson(["api", `users/${encodeURIComponent(login)}`]);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new Refusal(
      `GET /users/${login} answered without a user id, so the App's commit address is unknown`,
      `check the App's slug and run the command again, or ${ROLLBACK}`,
    );
  }
  return { kind: "app", login, appId, id, email: botEmail({ login, id }) };
}

/**
 * A mint error (the worker's message) that may pass on the next try (#220): a request without an
 * answer (`request failed (<code>)`), a 5xx, or no answer from the token worker in time. GitHub
 * refusing (401, 403, 404: no installation) or a broken config is not.
 */
const TRANSIENT_MINT = /: request failed \(|: HTTP 5\d\d\b|^no answer within /;

/**
 * The App actor for `configPath`. `tokens()` returns `{ token, slug, appId, … }` synchronously
 * (injectable for tests); `env` is the environment the child environments start from. Every
 * failure to act as the App is a `Refusal` naming the call (a failed mint a `MintRefusal`, marked
 * `transient` by `TRANSIENT_MINT`); nothing falls back to the ambient login.
 */
export function appActor({ configPath, tokens = defaultTokens(configPath), env = process.env }) {
  let bot = null;
  let urls = null;
  const minted = (call) => {
    try {
      return tokens();
    } catch (error) {
      throw new MintRefusal(
        `${call} must act as the GitHub App, but no installation token could be minted: ${error.message}`,
        `fix the cause (${APP_CHECK}), or ${ROLLBACK}`,
        TRANSIENT_MINT.test(error.message),
      );
    }
  };
  const login = () => `${minted("the App identity").slug}[bot]`;
  const actor = {
    bot() {
      if (bot === null) {
        const { slug, appId } = minted("the App identity");
        bot = lookupBot(slug, appId);
      }
      return bot;
    },
    ghEnv: (args) => execEnv(env, minted(`gh ${args.slice(0, 2).join(" ")}`).token),
    gitEnv(args) {
      const { token } = minted(`git ${args[0]}`);
      if (urls === null) {
        const found = originUrls(env);
        checkAppRemote(found);
        checkHeaderWins(found, appGitEnv({ env, token, urls: found }), token);
        urls = found;
      }
      return appGitEnv({ env, token, urls });
    },
    commitEnv: () => ({ ...env, ...botCommitEnv(actor.bot()) }),
    ghDenied: (args, result) => ghDenied(args, result, login),
    gitDenied: (args, result) => gitDenied(args, result, login),
  };
  return actor;
}

/** The identity of `command` under `policy` and this process's environment, with its tracker. */
export function identityOf(policy, command) {
  const identity = selectIdentity({ policy, env: process.env, command, configExists: existsSync });
  return { ...identity, tracker: adapterName(policy) };
}

/** The actor `identity` (from `selectIdentity`) acts through: null under `shared`. */
export function actorFor(identity) {
  return identity.kind === "app" ? appActor({ configPath: identity.configPath }) : null;
}

/**
 * Prints what `command` acts as (`identityLines`) and returns the facts the PR body states: the
 * bot user under `app` (minted and looked up now, so a refusal comes before any change), and the
 * tracker adapter (`identity.tracker`).
 */
export function announceIdentity(command, identity, print) {
  const actor = actingAs();
  const who = actor === null ? { kind: "shared", reason: identity.reason } : actor.bot();
  const facts = { ...who, tracker: identity.tracker };
  for (const line of identityLines(command, facts)) print(line);
  return facts;
}
