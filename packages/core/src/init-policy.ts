import { parsePolicy } from "./policy.ts";
import type { Policy } from "./policy.ts";

/**
 * What a new repository protects from its first day: the files that steer the gate and the agent.
 * The list names every harness, every package manager and every build tool, whatever was detected,
 * so adding a harness, switching the manager or adding a part in another language later needs no
 * policy change. Per ecosystem: manifests, lockfiles, lint and compiler config; test-runner and
 * formatter config stay off it.
 */
export const INITIAL_PROTECTED_PATHS: readonly string[] = [
  // CI, git hooks and the harnesses' hook and settings directories.
  ".github/**",
  ".githooks/**",
  ".claude/**",
  ".cursor/**",
  ".codex/**",
  ".omp/**",
  // The policy and the gate's check list themselves, and the ratchet's linter configs.
  ".aletha/policy.json",
  ".aletha/gate.json",
  ".aletha/ratchet/**",
  // The switches of the factory and the agent it starts (docs/architecture/factory.md).
  ".aletha/automations.json",
  // The public keys `aletha receipt check` trusts on the base ref (#585): pinning one needs a human.
  // The receipts under `.delos/receipts/` stay with the agent, which commits them with its change.
  ".delos/keys/**",
  // Lint and compiler config, and the manifests that name the scripts the gate runs.
  "**/eslint.config.*",
  "**/tsconfig*.json",
  "**/package.json",
  "**/angular.json",
  // Lockfiles and package-manager config of pnpm, npm, Yarn and Bun.
  "**/pnpm-lock.yaml",
  "**/pnpm-workspace.yaml",
  "**/.pnpmfile.*",
  "**/package-lock.json",
  "**/npm-shrinkwrap.json",
  "**/yarn.lock",
  "**/.yarnrc.yml",
  "**/bun.lock",
  "**/bun.lockb",
  "**/.npmrc",
  // Maven and Gradle: build files, wrappers, lockfiles, and what Gradle keeps in `gradle/`.
  "**/pom.xml",
  "**/mvnw",
  "**/mvnw.cmd",
  "**/.mvn/**",
  "**/build.gradle",
  "**/build.gradle.kts",
  "**/settings.gradle",
  "**/settings.gradle.kts",
  "**/gradle.properties",
  "**/gradlew",
  "**/gradlew.bat",
  "**/gradle.lockfile",
  "**/settings-gradle.lockfile",
  "**/gradle/wrapper/**",
  "**/gradle/*.versions.toml",
  "**/gradle/verification-*",
  "**/gradle/*.gradle",
  "**/gradle/*.gradle.kts",
  "**/gradle/init.d/**",
  // Rust: Cargo's manifest, lockfile and config, the toolchain, clippy and cargo-deny.
  "**/Cargo.toml",
  "**/Cargo.lock",
  "**/rust-toolchain",
  "**/rust-toolchain.toml",
  "**/.cargo/**",
  "**/clippy.toml",
  "**/.clippy.toml",
  "**/deny.toml",
  // Python: manifests and lockfiles of pip, pip-tools, uv, Poetry, PDM and Pipenv; the settings of
  // uv and Poetry, which the PR workflow's install obeys (#730); ruff, flake8, pylint, mypy, pyright,
  // import-linter.
  "**/pyproject.toml",
  "**/setup.py",
  "**/setup.cfg",
  "**/requirements*.txt",
  "**/requirements*.in",
  "**/requirements/*.txt",
  "**/requirements/*.in",
  "**/uv.lock",
  "**/poetry.lock",
  "**/uv.toml",
  "**/poetry.toml",
  "**/pdm.lock",
  "**/Pipfile",
  "**/Pipfile.lock",
  "**/ruff.toml",
  "**/.ruff.toml",
  "**/.flake8",
  "**/.pylintrc",
  "**/pylintrc",
  "**/mypy.ini",
  "**/.mypy.ini",
  "**/pyrightconfig.json",
  "**/.importlinter",
  // PHP: Composer; PHPStan, Psalm, PHP_CodeSniffer, deptrac.
  "**/composer.json",
  "**/composer.lock",
  "**/phpstan*.neon*",
  "**/psalm*.xml*",
  "**/*phpcs.xml*",
  "**/deptrac*.yaml",
  // Go: modules, workspaces, golangci-lint.
  "**/go.mod",
  "**/go.sum",
  "**/go.work",
  "**/go.work.sum",
  "**/.golangci.*",
  // Toolchain version files: they pick the compiler and runtime the gate's checks run on (#714).
  // `.nvmrc` and `.node-version` stay off: the workflow pins Node itself and reads neither.
  "**/.java-version",
  "**/.sdkmanrc",
  "**/.tool-versions",
  "**/.python-version",
  "**/.php-version",
  "**/.go-version",
  // What an agent is told, and who owns what.
  "**/AGENTS.md",
  "**/CLAUDE.md",
  ".agents/skills/*/SKILL.md",
  "**/CODEOWNERS",
];

/** What `initialPolicy` cannot know by itself. */
export interface InitialPolicyAnswers {
  /** The repository on GitHub, `<owner>/<repo>`. */
  repo: string;
}

/**
 * Plans the first `.aletha/policy.json` of a repository that starts with Aletha: auto-merge off
 * (so no override), one ticket in progress, `INITIAL_PROTECTED_PATHS`. Code owner, agent paths,
 * identity, tracker and overrides are decisions the repository takes later and are left out. The
 * result went through `parsePolicy`: a `repo` that is not `<owner>/<repo>` throws its
 * `PolicyError` (`board.repo: …`).
 */
export function initialPolicy({ repo }: InitialPolicyAnswers): Policy {
  return parsePolicy({
    schema: 1,
    board: { repo },
    branchPrefix: "agent/",
    wip: { maxInProgress: 1 },
    protectedPaths: [...INITIAL_PROTECTED_PATHS],
    autoMerge: { enabled: false, mode: "native", method: "squash" },
  });
}
