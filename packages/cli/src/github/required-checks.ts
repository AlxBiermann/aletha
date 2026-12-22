import { parseBranchProtection, parseBranchRules } from "@aletha/core";
import type { RequiredCheck, RequiredChecks } from "@aletha/core";
import { GithubFailure } from "./client.ts";
import type { GithubApi, Reply } from "./client.ts";

/** What `read` returns; null when GitHub answered 403 or 404: it does not let the token see that. */
export async function readable<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof GithubFailure && (error.status === 403 || error.status === 404)) {
      return null;
    }
    throw error;
  }
}

/** The checks the rulesets that apply to the branch at `path` require, all pages. */
async function rulesetChecks(api: GithubApi, path: string): Promise<RequiredCheck[]> {
  const checks: RequiredCheck[] = [];
  for (let next: URL | null = api.url(path, { per_page: "100" }); next !== null;) {
    const page: Reply<RequiredCheck[]> = await api.get(next, parseBranchRules);
    checks.push(...page.value);
    next = page.next;
  }
  return checks;
}

/**
 * The status checks `branch` requires in the repository at the API path `repo`: its rulesets and
 * its classic protection. A 403 or 404 leaves that source unread instead of failing the fetch.
 */
export async function branchRequiredChecks(
  api: GithubApi,
  repo: string,
  branch: string,
): Promise<RequiredChecks> {
  const name = encodeURIComponent(branch);
  const rules = await readable(() => rulesetChecks(api, `${repo}/rules/branches/${name}`));
  const classic = await readable(
    async () => (await api.get(api.url(`${repo}/branches/${name}`), parseBranchProtection)).value,
  );
  return {
    branch,
    checks: [...(rules ?? []), ...(classic ?? [])],
    unread: [
      ...(rules === null ? (["ruleset"] as const) : []),
      ...(classic === null ? (["branch protection"] as const) : []),
    ],
  };
}
