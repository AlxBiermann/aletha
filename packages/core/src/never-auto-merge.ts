import { protectedFiles } from "./policy-paths.ts";

// F-1: what no automation merges, on any level (PRD, non-goals): infrastructure, migrations, auth,
// deploy and CI configuration, what handles money and secrets, and the files that decide what Aletha
// may do. Names are a heuristic: a repository adds its own paths in `protectedPaths`; nothing takes one
// of these away. Pure.

/** The kinds of path that never merge by themselves. */
export type NeverAutomaticKind =
  | "CI configuration"
  | "infrastructure"
  | "migrations"
  | "auth"
  | "deploy"
  | "payments"
  | "secrets"
  | "rules";

interface Names {
  /** Matched at any depth with case ignored, as `protectedPaths` are. */
  readonly globs: readonly string[];
  /** Matched against each lower-case word of each file and folder name (`wordsOf`). */
  readonly words: RegExp | null;
}

export const NEVER_AUTO_MERGE: Readonly<Record<NeverAutomaticKind, Names>> = {
  "CI configuration": {
    globs: [
      "**/.github/**",
      "**/.gitlab/**",
      "**/.gitlab-ci*",
      "**/.gitea/**",
      "**/.forgejo/**",
      "**/.circleci/**",
      "**/.buildkite/**",
      "**/.teamcity/**",
      "**/.woodpecker/**",
      "**/.woodpecker.*",
      "**/.travis.y*ml",
      "**/.drone.*",
      "**/appveyor.y*ml",
      "**/azure-pipelines*",
      "**/azure-pipelines*/**",
      "**/.azure-pipelines*",
      "**/.azure-pipelines*/**",
      "**/.azuredevops/**",
      "**/bitbucket-pipelines*",
      "**/cloudbuild*",
      "**/Jenkinsfile*",
      "**/ci/**",
      "**/action.y*ml",
    ],
    words: null,
  },
  infrastructure: {
    globs: [
      "**/compose*.y*ml",
      "**/*.tf",
      "**/*.tf.json",
      "**/*.tfvars",
      "**/*.hcl",
      "**/*.bicep",
      "**/Chart.y*ml",
      "**/kustomization.y*ml",
      "**/cdk.json",
      "**/serverless.*",
    ],
    words:
      /^(?:infra|infrastructure|terraform|docker|dockerfile|dockerignore|containerfile|helm|helmfile|k8s|kubernetes|ansible|cloudformation|pulumi|nginx|caddyfile)$/,
  },
  migrations: {
    globs: ["**/V*__*.sql", "**/schema.prisma", "**/schema.rb", "**/structure.sql"],
    words: /^(?:migrat(?:e|es|ed|ing|ion|ions|or|ors)|alembic|flyway|liquibase)$/,
  },
  auth: {
    globs: [],
    // Every word that starts or ends with "auth", but not "author", "authoring" or "authority".
    words:
      /^(?:auth(?!or(?!i[sz]))|oauth|oidc|jwt|saml|passw(?:or)?d)|auth$|^(?:sso|iam|rbac|acl|sessions?|permissions?|logins?|logout|signin|signup|credentials?)$/,
  },
  deploy: {
    globs: [
      "**/Procfile*",
      "**/fly*.toml",
      "**/vercel.json",
      "**/netlify.toml",
      "**/render.y*ml",
      "**/railway.*",
      "**/wrangler.*",
      "**/app.y*ml",
      "**/ecosystem.config.*",
    ],
    words: /^(?:deploy|deploys|deployer|deployments?)$/,
  },
  payments: { globs: [], words: /^(?:payments?|payouts?|billing)$/ },
  secrets: {
    globs: ["**/.env", "**/.env.*"],
    words: /^(?:secrets?|crypto|cryptography|keystore|(?:en|de)crypt(?:ion|or|er)?)$/,
  },
  rules: {
    globs: [
      "**/.aletha/policy.json",
      "**/.aletha/automations.json",
      "**/.aletha/gate.json",
      "**/CODEOWNERS",
    ],
    words: null,
  },
};

/** The words of one file or folder name: camelCase split and unsplit, and each two neighbours joined. */
function wordsOfName(name: string): string[] {
  const plain = name.toLowerCase().split(/[^a-z0-9]+/);
  const split = name
    .replaceAll(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replaceAll(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/);
  return [...plain, ...split, ...split.map((word, index) => `${word}${split[index + 1] ?? ""}`)];
}

/**
 * The words of `path` in lower case: `src/requireAuth.ts` has `require` and `auth`, `SignInForm.tsx`
 * `signin`, `K8S` itself. A number at a word's end is dropped (`oauth2`).
 */
const wordsOf = (path: string): string[] =>
  path
    .normalize("NFKC")
    .split("/")
    .flatMap(wordsOfName)
    .map((word) => word.replace(/\d+$/, ""));

/** A file no automation merges, and why. */
export interface NeverAutomatic {
  readonly file: string;
  readonly kind: NeverAutomaticKind;
}

const KINDS = Object.keys(NEVER_AUTO_MERGE) as NeverAutomaticKind[];

function isKind(file: string, kind: NeverAutomaticKind): boolean {
  const { globs, words } = NEVER_AUTO_MERGE[kind];
  if (protectedFiles([file], globs).length > 0) return true;
  return words !== null && wordsOf(file).some((word) => words.test(word));
}

/** The `files` that never merge by themselves, each once per kind it belongs to. */
export function neverAutomatic(files: readonly string[]): NeverAutomatic[] {
  return KINDS.flatMap((kind) =>
    files.filter((file) => isKind(file, kind)).map((file) => ({ file, kind })),
  );
}
