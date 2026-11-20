// The GitHub App actor of the ticket tools (#125): its installation token (minted by
// `tools/identity/app-token.mjs` in a worker thread, see `tools/identity/sync-token.mjs`), its bot
// user, and the child environments of `gh` and git that carry them. `tools/ticket/github.mjs` asks
// it for every call; under `shared` there is no actor and every call runs as before.
import { CONFIG_ENV, execEnv } from "../identity/app-token.mjs";
import { syncTokenSource } from "../identity/sync-token.mjs";
import { Refusal, git, ghJson } from "./github.mjs";
import {
  IDENTITY_ENV,
  appGitEnv,
  botCommitEnv,
  botEmail,
  checkAppRemote,
  ghDenied,
  gitDenied,
} from "./identity.mjs";

const TOKEN_MODULE = new URL("../identity/app-token.mjs", import.meta.url).href;

/** The default token getter: the helper's `appTokenSource` for the config at `configPath`. */
function defaultTokens(configPath) {
  return syncTokenSource({
    module: TOKEN_MODULE,
    exportName: "appTokenSource",
    options: { env: { [CONFIG_ENV]: configPath } },
  });
}

/** `git remote get-url [--push] origin`, `insteadOf` expanded. */
function originUrls() {
  return [[], ["--push"]].map((flag) => {
    const result = git(["remote", "get-url", ...flag, "origin"]);
    if (result.code !== 0) {
      throw new Refusal(
        `git remote get-url ${flag.join("")} origin failed`,
        "add an origin remote",
      );
    }
    return result.stdout.trim();
  });
}

/**
 * The App actor for `configPath`. `tokens()` returns `{ token, slug, appId, … }` synchronously
 * (injectable for tests); `env` is the environment the child environments start from. Every
 * failure to act as the App is a `Refusal` naming the call; nothing falls back to the ambient login.
 */
export function appActor({ configPath, tokens = defaultTokens(configPath), env = process.env }) {
  let bot = null;
  let remoteChecked = false;
  const minted = (call) => {
    try {
      return tokens();
    } catch (error) {
      throw new Refusal(
        `${call} must act as the GitHub App, but no installation token could be minted: ${error.message}`,
        `fix the cause (node tools/identity/app-token.mjs check shows it; owner checklist on #29), or roll back for this invocation with ${IDENTITY_ENV}=shared`,
      );
    }
  };
  const actor = {
    kind: "app",
    login: (call = "the App identity") => `${minted(call).slug}[bot]`,
    /** `{ kind, login, appId, id, email }` of the bot user (`GET /users/<slug>[bot]`, cached). */
    bot() {
      if (bot === null) {
        const { slug, appId } = minted("the App identity");
        const login = `${slug}[bot]`;
        const { id } = ghJson(["api", `users/${encodeURIComponent(login)}`]);
        bot = { kind: "app", login, appId, id, email: botEmail({ login, id }) };
      }
      return bot;
    },
    ghEnv: (args) => execEnv(env, minted(`gh ${args.slice(0, 2).join(" ")}`).token),
    gitEnv(args) {
      if (!remoteChecked) checkAppRemote(originUrls());
      remoteChecked = true;
      return appGitEnv({ env, token: minted(`git ${args[0]}`).token });
    },
    commitEnv: () => ({ ...env, ...botCommitEnv(actor.bot()) }),
    mergeFlags: () => ["--author-email", actor.bot().email],
    ghDenied: (args, result) => ghDenied(args, actor.login(), result),
    gitDenied: (args, result) => gitDenied(args, actor.login(), result),
  };
  return actor;
}

/** The actor `identity` (from `selectIdentity`) acts through: null under `shared`. */
export function actorFor(identity) {
  return identity.kind === "app" ? appActor({ configPath: identity.configPath }) : null;
}

/** What `start`, `ship` and the PR body say about the identity: the bot under `app`. */
export function identityFacts(identity, actor) {
  return actor === null ? { kind: "shared", reason: identity.reason } : actor.bot();
}
