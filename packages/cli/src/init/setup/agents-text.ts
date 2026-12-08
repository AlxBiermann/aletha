import { RATCHET_ESLINT_CONFIG_PATH, ratchetCommands } from "@aletha/core";

/** The ratchet's command lines the text names (`ratchetCommands(…)`). */
interface RatchetText {
  /** The command that lowers the baseline (`update`). */
  readonly update: string;
  /** The command that admits a new rule's existing counts (`admit`). */
  readonly admit: string;
}

/** The command lines the `AGENTS.md` text names. */
export interface AgentsTextInput {
  /** The Aletha CLI in the repository, for example `pnpm exec aletha`. */
  readonly cli: string;
  /** The ratchet's commands; null for a repository without the ratchet, whose text names none. */
  readonly ratchet: RatchetText | null;
}

/** The text's command lines for the CLI and, on a root with `package.json`, its ESLint. */
export function agentsTextInput(input: {
  readonly cli: string;
  readonly javascript: { readonly eslint: string } | null;
}): AgentsTextInput {
  const { cli, javascript } = input;
  if (javascript === null) return { cli, ratchet: null };
  const { update, admit } = ratchetCommands({ cli, eslint: javascript.eslint });
  return { cli, ratchet: { update, admit } };
}

/**
 * The rules that the baseline only shrinks and that a new rule's counts are admitted only in a
 * change to the paths the `ratchet` row names, for a repository with the ratchet.
 */
function baselineRule(ratchet: RatchetText | null): string[] {
  if (ratchet === null) return [];
  return [
    "- The baseline `.aletha/baseline.json` only shrinks. After a violation was removed, lower it:",
    `  \`${ratchet.update}\``,
    `- After upgrading eslint-plugin-aletha or turning a rule on in \`${RATCHET_ESLINT_CONFIG_PATH}\`,`,
    "  admit the new rule's existing violations and commit the baseline in the same change:",
    `  \`${ratchet.admit}\``,
    "  The gate accepts them only in a change to that config, the root `package.json` or its pnpm,",
    "  npm, Yarn or Bun lockfile; these are protected paths, so the code owner merges that change.",
  ];
}

/**
 * What an agent in a repository set up by `init` has to know, as Markdown without a title: the
 * gate, the stop hook, how work is proven, and the rules no check can explain by itself.
 * `init` writes it as `AGENTS.md` under a title, or prints it for an `AGENTS.md` that exists.
 */
export function agentsSection({ cli, ratchet }: AgentsTextInput): string[] {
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
    ...baselineRule(ratchet),
    "- A human corrected you, or the same mistake happened twice: record it with",
    `  \`${cli} correct add --class <class> --source <url> --note <sentence>\`.`,
  ];
}

/** The text of the `AGENTS.md` that `init` writes into a repository without one. */
export function agentsMd(input: AgentsTextInput): string {
  return ["# Working in this repository", "", ...agentsSection(input), ""].join("\n");
}
