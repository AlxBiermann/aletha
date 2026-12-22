// The step that makes an installation token of the team's own GitHub App in a rendered workflow
// (docs/architecture/factory.md, "Tokens"): what it opens, merges or pushes starts workflows, which
// nothing done with `GITHUB_TOKEN` does. Pure.

// v3.5.0 has no other user in this repository.
const CREATE_TOKEN =
  "actions/create-github-app-token@acaece7d8da19e4b5d04e168913c70a76932682e # v3.5.0";

/** Where the team keeps its App: a variable with the client ID, a secret with the private key. */
export interface AppCredentials {
  readonly idVar: string;
  readonly keySecret: string;
}

/** A permission of a job or a token, and why it is needed. */
export interface Permission {
  readonly name: string;
  readonly access: "read" | "write";
  readonly why: string;
}

/** The token that step made, as a later step's `env` names it. */
export const APP_TOKEN = "${{ steps.app-token.outputs.token }}";

/** GitHub's rule for the names of variables and secrets. */
const NAME = /^(?!GITHUB_)[A-Za-z_][A-Za-z0-9_]*$/i;

/** The App the two options name, null for none, or the refusal lines. */
export function appCredentials(
  idVar: string | undefined,
  keySecret: string | undefined,
): AppCredentials | null | { readonly issues: readonly string[] } {
  if (idVar === undefined && keySecret === undefined) return null;
  if (idVar === undefined || keySecret === undefined) {
    return {
      issues: ["app: needs both the variable with its client ID and the secret with its key"],
    };
  }
  const bad = [idVar, keySecret].filter((name) => !NAME.test(name));
  if (bad.length === 0) return { idVar, keySecret };
  return {
    issues: bad.map(
      (name) => `app: ${JSON.stringify(name)} is not the name of a variable or secret`,
    ),
  };
}

/** The step; its token has `permissions` and no other, in this repository only. */
export function appTokenStep(app: AppCredentials, permissions: readonly Permission[]): string[] {
  return [
    "      # The App's token: only what this job needs, revoked when the job ends.",
    "      - name: Token of the team's GitHub App",
    "        id: app-token",
    `        uses: ${CREATE_TOKEN}`,
    "        with:",
    `          client-id: \${{ vars.${app.idVar} }}`,
    `          private-key: \${{ secrets.${app.keySecret} }}`,
    ...permissions.map(({ name, access }) => `          permission-${name}: ${access}`),
  ];
}
