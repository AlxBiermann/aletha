import { parsePolicy } from "./policy.ts";
import type { Policy } from "./policy.ts";

/**
 * What a new repository protects from its first day: the files that steer the gate and the agent.
 * The list names every harness and every package manager, whatever was detected, so adding a
 * harness or switching the manager later needs no policy change.
 */
export const INITIAL_PROTECTED_PATHS: readonly string[] = [
  // CI, git hooks and the harnesses' hook and settings directories.
  ".github/**",
  ".githooks/**",
  ".claude/**",
  ".cursor/**",
  ".codex/**",
  ".omp/**",
  // The policy and the gate's check list themselves.
  ".aletha/policy.json",
  ".aletha/gate.json",
  // Lint and compiler config, and the manifests that name the scripts the gate runs.
  "**/eslint.config.*",
  "**/tsconfig*.json",
  "**/package.json",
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
