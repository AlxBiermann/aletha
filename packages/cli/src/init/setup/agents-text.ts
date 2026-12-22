import { RATCHET_ESLINT_CONFIG_PATH, ratchetCommands } from "@aletha/core";
import type { LintPreset, SarifStep } from "@aletha/core";
import { ruleTableBlock } from "./rule-table.ts";

/** The id of the ratchet step that runs Aletha's own rules (`aletha rules`); the text names its tool `aletha`. */
export const OWN_RULES_ID = "aletha-rules";

/** The ratchet's command lines the text names (`ratchetCommands(…)`), and what admits a rule. */
interface RatchetText {
  /** The command that lowers the baseline (`update`). */
  readonly update: string;
  /** The command that admits a new rule's existing counts (`admit`). */
  readonly admit: string;
  /** What is upgraded to bring a new rule: the plugin, the steps' linters, aletha for its own rules. */
  readonly upgraded: string;
  /** The configs a rule is turned on in; "" when no config of the ratchet holds one. */
  readonly configs: string;
  /** The lines naming the paths whose change lets the gate accept admitted counts. */
  readonly accepted: readonly string[];
}

/** The command lines the `AGENTS.md` text names. */
export interface AgentsTextInput {
  /** The Aletha CLI in the repository, for example `pnpm exec aletha`. */
  readonly cli: string;
  /** The ratchet's commands; null for a repository without the ratchet, whose text names none. */
  readonly ratchet: RatchetText | null;
  /** The ids of the gate rows the rules may name (`keptRows`). */
  readonly rows: readonly string[];
  /** Whether a harness is wired, so the stop hook holds a session. */
  readonly stopHook: boolean;
  /** Whether the file it is added to holds the enforcement table, so the text brings no second. */
  readonly hasTable: boolean;
}

const ESLINT_CONFIG = `\`${RATCHET_ESLINT_CONFIG_PATH}\``;
const PROTECTED = "these are protected paths, so the code owner merges that change.";

/** `items` as `a, b or c`. */
function orList(items: readonly string[]): string {
  return items.length < 2
    ? items.join("")
    : `${items.slice(0, -1).join(", ")} or ${items.at(-1) ?? ""}`;
}

/** What admits a new rule: ESLint's paths (with `eslint`), then each step's linter and paths, each preset's configs. */
function admissionText(
  eslint: boolean,
  presets: readonly LintPreset[],
  steps: readonly SarifStep[],
) {
  if (steps.length === 0) {
    return {
      upgraded: "eslint-plugin-aletha",
      configs: ESLINT_CONFIG,
      accepted: [
        "  The gate accepts them only in a change to that config, the root `package.json` or its pnpm,",
        `  npm, Yarn or Bun lockfile; ${PROTECTED}`,
      ],
    };
  }
  const once = (items: readonly string[]) => [...new Set(items)];
  const quoted = (paths: readonly string[]) => once(paths).map((path) => `\`${path}\``);
  const npm = eslint
    ? [ESLINT_CONFIG, "the root `package.json` or its pnpm, npm, Yarn or Bun lockfile"]
    : [];
  const paths = quoted(steps.flatMap(({ admission }) => admission));
  const tools = steps.map(({ id }) => (id === OWN_RULES_ID ? "aletha" : id));
  return {
    upgraded: orList([...(eslint ? ["eslint-plugin-aletha"] : []), ...once(tools)]),
    configs: orList([
      ...(eslint ? [ESLINT_CONFIG] : []),
      ...quoted(presets.flatMap(({ configs }) => configs.map(({ path }) => path))),
    ]),
    accepted: [
      `  The gate accepts them only in a change to ${orList([...npm, "a file under `.aletha/ratchet/`", ...paths])};`,
      `  ${PROTECTED}`,
    ],
  };
}

/**
 * The text's command lines for the CLI and the ratchet: ESLint on a root with `package.json`, and
 * the ratchet's SARIF steps `steps` (`ratchetSteps`), whose configs are those of `presets`.
 */
export function agentsTextInput(input: {
  readonly cli: string;
  readonly javascript: { readonly eslint: string } | null;
  readonly presets: readonly LintPreset[];
  readonly steps: readonly SarifStep[];
  readonly harnesses: readonly unknown[];
  readonly rows: readonly string[];
  readonly hasTable: boolean;
}): AgentsTextInput {
  const { cli, javascript, presets, steps, rows, hasTable } = input;
  const common = { cli, rows, hasTable, stopHook: input.harnesses.length > 0 };
  if (javascript === null && steps.length === 0) return { ...common, ratchet: null };
  const eslint = javascript === null ? {} : { eslint: javascript.eslint };
  const { update, admit } = ratchetCommands({ cli, ...eslint, sarifSteps: steps });
  return {
    ...common,
    ratchet: { update, admit, ...admissionText(javascript !== null, presets, steps) },
  };
}

/**
 * How to lower the baseline, and that a new rule's counts are admitted only in a change to the
 * paths the `ratchet` row names, for a repository with the ratchet.
 */
function baselineSteps(ratchet: RatchetText | null): string[] {
  if (ratchet === null) return [];
  return [
    "- After a violation was removed, lower the baseline `.aletha/baseline.json`:",
    `  \`${ratchet.update}\``,
    `- After upgrading ${ratchet.upgraded}${ratchet.configs === "" ? "" : ` or turning a rule on in ${ratchet.configs}`},`,
    "  admit the new rule's existing violations and commit the baseline in the same change:",
    `  \`${ratchet.admit}\``,
    ...ratchet.accepted,
  ];
}

/** The section with the enforcement table; none for a file that has it. */
function rulesSection({ cli, rows, stopHook, hasTable }: AgentsTextInput): string[] {
  if (hasTable) return [];
  return [
    "## Rules",
    "",
    "A rule nobody enforces is a wish. This table names the enforcer of each one;",
    `\`${cli} correct table --write\` keeps it, adds a row for each class of the correction queue that`,
    "has a check, and marks a rule without one `**none**`. Rows you add stay.",
    "",
    ...ruleTableBlock(rows, stopHook),
    "",
  ];
}

/**
 * What an agent in a repository set up by `init` has to know, as Markdown without a title: the
 * gate, the stop hook, how work is proven, the rules with what enforces each, and how to keep
 * them.
 * `init` writes it as `AGENTS.md` under a title, or prints it for an `AGENTS.md` that exists.
 */
export function agentsSection(input: AgentsTextInput): string[] {
  const { cli, ratchet } = input;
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
    ...rulesSection(input),
    "## Working with the rules",
    "",
    "- The paths under `protectedPaths` in `.aletha/policy.json` (hooks, CI, lint and compiler config,",
    "  manifests, this file) change only when the task is about them.",
    ...baselineSteps(ratchet),
    "- A human corrected you, or the same mistake happened twice: record it with",
    `  \`${cli} correct add --class <class> --source <url> --note <sentence>\`. The \`correct\` skill`,
    "  says how, and how a class with two entries becomes a check.",
  ];
}

/** The text of the `AGENTS.md` that `init` writes into a repository without one. */
export function agentsMd(input: AgentsTextInput): string {
  return ["# Working in this repository", "", ...agentsSection(input), ""].join("\n");
}
