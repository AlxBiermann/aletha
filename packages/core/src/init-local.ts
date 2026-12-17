import { initialGateConfig } from "./init-gate.ts";
import type { InitialGateConfig, InitialGateInput } from "./init-gate.ts";
import { initialPolicy } from "./init-policy.ts";
import { parsePolicy } from "./policy.ts";
import type { Policy } from "./policy.ts";

/** What `localPolicy` cannot know by itself. */
export interface LocalPolicyAnswers {
  /** The full ref a task branch starts from and is measured against (`refs/…`). */
  readonly base: string;
}

/**
 * Plans the `.aletha/policy.json` of a repository's local folder (`aletha init --local`, local
 * mode): the tracker `local`, no `board`, `base`, and from `initialPolicy` the branch prefix, one
 * task in progress, the protected paths and auto-merge off. Of `initialPolicy` only those
 * defaults are taken, never its `board`. The result went through `parsePolicy`: a `base` that is
 * no full ref name throws its `PolicyError` (`base: …`).
 */
export function localPolicy({ base }: LocalPolicyAnswers): Policy {
  const { branchPrefix, wip, protectedPaths, autoMerge } = initialPolicy({ repo: "local/local" });
  return parsePolicy({
    schema: 1,
    tracker: { adapter: "local" },
    base,
    branchPrefix,
    wip,
    protectedPaths,
    autoMerge,
  });
}

/** What `localGateConfig` is given: the CLI's command line and the repository's scripts. */
export type LocalGateInput = Pick<InitialGateInput, "cli" | "scripts">;

/**
 * The `.aletha/gate.json` of a repository's local folder: one row per script among `lint`,
 * `typecheck` and `test` it has (`initialGateConfig`'s commands), then the built-ins `skills`,
 * `corrections`, `feature-map` (`aletha/map-lint`) and `evidence` (`aletha/evidence`). No ratchet
 * row (its ESLint config and plugin would change the repository's manifest), no build tool rows
 * and no `map-drift` row: the maps are not in git, so local mode has no drift check. Throws
 * `initialGateConfig`'s `InitGateError` for a blank or multi-line `cli` or `scripts.run`.
 */
export function localGateConfig({ cli, scripts }: LocalGateInput): InitialGateConfig & {
  readonly stop: { readonly next: string; readonly handoff: string };
} {
  const { checks } = initialGateConfig({
    cli,
    ...(scripts === undefined ? {} : { scripts }),
    typescript: false,
  });
  return {
    schema: 1,
    checks: [
      ...checks.filter(({ id }) => id !== "map-drift"),
      { id: "evidence", use: "aletha/evidence" },
    ],
    stop: {
      next: `Fix the cause. If blocked on a human decision, run \`${cli} task block {issue} "<question, options, your recommendation>"\`.`,
      handoff: `Round {rounds} is still red. Stop fixing and run \`${cli} task block {issue} "<what each round tried and what is still red>"\`.`,
    },
  };
}
