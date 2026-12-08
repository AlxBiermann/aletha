import { ratchetCommands } from "@aletha/core";

/** The command lines the `AGENTS.md` text names. */
export interface AgentsTextInput {
  /** The Aletha CLI in the repository, for example `pnpm exec aletha`. */
  readonly cli: string;
  /**
   * The command that lowers the ratchet's baseline (`ratchetCommands(…).update`); null for a
   * repository without the ratchet, whose text names no baseline.
   */
  readonly ratchetUpdate: string | null;
}

/** The text's command lines for the CLI and, on a root with `package.json`, its ESLint. */
export function agentsTextInput(input: {
  readonly cli: string;
  readonly javascript: { readonly eslint: string } | null;
}): AgentsTextInput {
  const { cli, javascript } = input;
  if (javascript === null) return { cli, ratchetUpdate: null };
  return { cli, ratchetUpdate: ratchetCommands({ cli, eslint: javascript.eslint }).update };
}

/** The rule that the baseline only shrinks, for a repository with the ratchet. */
function baselineRule(ratchetUpdate: string | null): string[] {
  if (ratchetUpdate === null) return [];
  return [
    "- The baseline `.aletha/baseline.json` only shrinks. After a violation was removed, lower it:",
    `  \`${ratchetUpdate}\``,
  ];
}

/**
 * What an agent in a repository set up by `init` has to know, as Markdown without a title: the
 * gate, the stop hook, how work is proven, and the rules no check can explain by itself.
 * `init` writes it as `AGENTS.md` under a title, or prints it for an `AGENTS.md` that exists.
 */
export function agentsSection({ cli, ratchetUpdate }: AgentsTextInput): string[] {
  return [
    "## The gate",
    "",
    "This repository uses Aletha: deterministic checks decide whether work is done, not the agent.",
    `\`${cli} gate run\` runs every check of \`.aletha/gate.json\` and ends with \`gate: GREEN\` or`,
    "`gate: RED (<ids>)`. A red check prints its fix: apply it at the cause, never weaken the check.",
    "A session on a ticket branch (the `branchPrefix` of `.aletha/policy.json`, then the issue number)",
    "ends only on a green gate: the stop hook runs the gate and holds the session while it is red.",
    "",
    "## Proof",
    "",
    `- Drive a changed feature the way a user does: \`${cli} verify drive <feature> --record\`.`,
    "  No `verify-<app>` skill yet: run the `create-verification-skill` skill, which writes it.",
    `- Capture a proof for each claim: \`${cli} evidence run <id> "<claim>" -- <command>\`.`,
    "",
    "## Rules",
    "",
    "- The paths under `protectedPaths` in `.aletha/policy.json` (hooks, CI, lint and compiler config,",
    "  manifests, this file) change only when the task is about them.",
    ...baselineRule(ratchetUpdate),
    "- A human corrected you, or the same mistake happened twice: record it with",
    `  \`${cli} correct add --class <class> --source <url> --note <sentence>\`.`,
  ];
}

/** The text of the `AGENTS.md` that `init` writes into a repository without one. */
export function agentsMd(input: AgentsTextInput): string {
  return ["# Working in this repository", "", ...agentsSection(input), ""].join("\n");
}
