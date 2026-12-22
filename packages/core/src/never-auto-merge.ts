import { protectedFiles } from "./policy-paths.ts";

// F-1: what no automation merges, on any level (PRD, non-goals): infrastructure, migrations, auth,
// deploy and CI configuration, and the files that decide what Aletha may do. Names are a heuristic:
// a repository adds its own paths in `protectedPaths`; nothing takes one of these away. Pure.

/** The kinds of path that never merge by themselves. */
export type NeverAutomaticKind =
  "CI configuration" | "infrastructure" | "migrations" | "auth" | "deploy" | "rules";

const NAMES: Readonly<Record<NeverAutomaticKind, readonly string[]>> = {
  "CI configuration": [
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
    "**/azure-pipelines*/**",
    "**/.azure-pipelines*/**",
    "**/.azuredevops/**",
    "**/bitbucket-pipelines*",
    "**/cloudbuild*",
    "**/Jenkinsfile*",
  ],
  infrastructure: [
    "**/Dockerfile*",
    "**/*.dockerfile",
    "**/Containerfile*",
    "**/.dockerignore",
    "**/docker/**",
    "**/docker-compose*",
    "**/compose*.y*ml",
    "**/*.tf",
    "**/*.tf.json",
    "**/*.tfvars",
    "**/*.hcl",
    "**/terraform/**",
    "**/infra/**",
    "**/infrastructure/**",
    "**/helm/**",
    "**/Chart.y*ml",
    "**/helmfile*",
    "**/k8s/**",
    "**/kubernetes/**",
    "**/kustomization.y*ml",
    "**/ansible/**",
    "**/cloudformation/**",
    "**/pulumi*",
    "**/cdk.json",
    "**/serverless.*",
    "**/nginx*",
    "**/Caddyfile*",
  ],
  migrations: [
    "**/migrations/**",
    "**/migration/**",
    "**/migrate/**",
    "**/alembic/**",
    "**/flyway/**",
    "**/liquibase/**",
    "**/*.migration.*",
    "**/*-migration.*",
    "**/*_migration.*",
    "**/V*__*.sql",
    "**/schema.prisma",
    "**/schema.rb",
    "**/structure.sql",
  ],
  auth: [
    "**/auth/**",
    "**/authn/**",
    "**/authz/**",
    "**/authentication/**",
    "**/authorization/**",
    "**/oauth/**",
    "**/oauth2/**",
    "**/oidc/**",
    "**/saml/**",
    "**/sso/**",
    "**/iam/**",
    "**/rbac/**",
    "**/permissions/**",
    "**/login/**",
    "**/auth.*",
    "**/auth-*",
    "**/auth_*",
    "**/*-auth.*",
    "**/*_auth.*",
    "**/*.auth.*",
    "**/authn*",
    "**/authz*",
    "**/authentication*",
    "**/authorization*",
    "**/authservice*",
    "**/authcontroller*",
    "**/authguard*",
    "**/authmiddleware*",
    "**/authprovider*",
    "**/oauth*",
    "**/oidc*",
    "**/saml*",
    "**/jwt*",
    "**/permissions.*",
    "**/login.*",
  ],
  deploy: [
    "**/deploy/**",
    "**/deployment/**",
    "**/deployments/**",
    "**/deploy.*",
    "**/deploy-*",
    "**/deploy_*",
    "**/*-deploy.*",
    "**/*_deploy.*",
    "**/deployment.*",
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
  rules: [
    "**/.aletha/policy.json",
    "**/.aletha/automations.json",
    "**/.aletha/gate.json",
    "**/CODEOWNERS",
  ],
};

/** A folder's glob also names the entry itself: a script `bin/deploy`, a submodule or a symlink `src/auth`. */
const withBareName = (glob: string) => (glob.endsWith("/**") ? [glob, glob.slice(0, -3)] : [glob]);

/** Globs per kind, matched at any depth with case ignored, as `protectedPaths` are. */
export const NEVER_AUTO_MERGE: Readonly<Record<NeverAutomaticKind, readonly string[]>> = {
  "CI configuration": NAMES["CI configuration"].flatMap(withBareName),
  infrastructure: NAMES.infrastructure.flatMap(withBareName),
  migrations: NAMES.migrations.flatMap(withBareName),
  auth: NAMES.auth.flatMap(withBareName),
  deploy: NAMES.deploy.flatMap(withBareName),
  rules: NAMES.rules,
};

/** A file no automation merges, and why. */
export interface NeverAutomatic {
  readonly file: string;
  readonly kind: NeverAutomaticKind;
}

const KINDS = Object.keys(NAMES) as NeverAutomaticKind[];

/** The `files` that never merge by themselves, each once per kind it belongs to. */
export function neverAutomatic(files: readonly string[]): NeverAutomatic[] {
  return KINDS.flatMap((kind) =>
    protectedFiles(files, NEVER_AUTO_MERGE[kind]).map(({ file }) => ({ file, kind })),
  );
}
