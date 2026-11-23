import { GithubFailure } from "./client.ts";
import type { GithubCaller } from "./client.ts";

/**
 * The token from `env`: `GITHUB_TOKEN`, else `GH_TOKEN`. Never created, looked up elsewhere or
 * printed; without one, a `GithubFailure` naming both variables and the access `caller` needs.
 */
export function githubToken(
  env: Readonly<Record<string, string | undefined>>,
  caller: GithubCaller,
): string {
  // A blank variable counts as unset: it would be sent as `Bearer ` and blank every space when redacted.
  const variables = [env.GITHUB_TOKEN, env.GH_TOKEN];
  const token = variables.map((value) => value?.trim() ?? "").find((value) => value !== "") ?? "";
  if (token !== "") return token;
  throw new GithubFailure([
    `${caller.command}: no token: set GITHUB_TOKEN or GH_TOKEN in the environment; this command never creates or looks one up`,
    `${caller.command}: ${caller.access}`,
  ]);
}
