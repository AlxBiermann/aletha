// What a job that runs an agent must not hold (docs/architecture/factory.md, "The agent runner"):
// a process of the same user can read this process's environment and the checkout's git config.
import { FactoryFailure, gitOut } from "./config.ts";
import type { FactoryContext } from "./config.ts";

/** Tokens of GitHub and Actions, and everything named after a source of signals. */
const VARIABLES =
  /^(?:(?:GITHUB|GH)(?:_ENTERPRISE)?_TOKEN|ACTIONS_(?:ID_TOKEN_REQUEST|RUNTIME)_TOKEN|(?:SLACK|SENTRY|LINEAR)_\w+)$/i;
/** A user name or password in an http(s) URL, a password in any other. */
const URL_CREDENTIALS = /^(?:https?:\/\/[^/@]+@|[a-z][a-z0-9+.-]*:\/\/[^/@:]+:[^/@]+@)/i;
/** The config the agent's worktree shares; the user's and the machine's own are not in it. */
const REPOSITORY_SCOPES = new Set(["local", "worktree"]);

/** One git setting: the scope it is set in, its name and its value. */
interface Setting {
  readonly scope: string;
  readonly key: string;
  readonly value: string;
}

const inRepository = ({ scope }: Setting): boolean => REPOSITORY_SCOPES.has(scope);
const inUrl = (url: string | undefined): boolean => URL_CREDENTIALS.test(url ?? "");

/** Each kind of credential git's config can hold: what is printed of it, and how it is told. */
const KINDS: readonly (readonly [string, (setting: Setting) => boolean])[] = [
  ["http.extraheader", ({ key }) => /^http\.(?:.*\.)?extraheader$/i.test(key)],
  ["a remote URL", ({ key, value }) => /^remote\..*\.(?:push)?url$/i.test(key) && inUrl(value)],
  ["url.insteadOf", ({ key }) => inUrl(/^url\.(.*)\.(?:push)?insteadof$/i.exec(key)?.[1])],
  ["core.sshCommand", (set) => inRepository(set) && /^core\.sshcommand$/i.test(set.key)],
  [
    "credential.helper",
    (set) =>
      inRepository(set) && set.value !== "" && /^credential\.(?:.*\.)?helper$/i.test(set.key),
  ],
];

/** The kinds of credentials in the git config that applies at `cwd`, included files too. */
function configCredentials({ cwd, env }: FactoryContext): string[] {
  const listed = gitOut(["config", "--list", "--show-scope", "-z"], cwd, env).split("\0");
  const settings: Setting[] = [];
  for (let at = 0; at + 1 < listed.length; at += 2) {
    const [key = "", ...value] = (listed[at + 1] ?? "").split("\n");
    settings.push({ scope: listed[at] ?? "", key, value: value.join("\n") });
  }
  return KINDS.filter(([, holds]) => settings.some(holds)).map(([kind]) => kind);
}

/** Refuses a job that holds a credential an agent could use, naming where it is, never what. */
export function refuseCredentials(context: FactoryContext): void {
  const held = Object.entries(context.env).flatMap(([name, value]) =>
    VARIABLES.test(name) && value !== undefined && value !== "" ? [name] : [],
  );
  if (held.length > 0) {
    throw new FactoryFailure(
      `factory run: ${held.join(" and ")} is set; a job that runs an agent holds no token`,
    );
  }
  const kinds = configCredentials(context);
  if (kinds.length === 0) return;
  throw new FactoryFailure(
    `factory run: the git config holds credentials: ${kinds.join(", ")}`,
    "fix: check out with `persist-credentials: false`, without a token in a URL",
  );
}
