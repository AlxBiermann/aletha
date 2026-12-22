// The enforcement table of `AGENTS.md` as `init` and `update` plan it (L-3): whether the file will
// hold the block, and which rules its text states with the gate rows that enforce them.
// docs/architecture/correction-loop.md, "The enforcement table".
import {
  GATE_CONFIG_PATH,
  GateConfigError,
  RULES_END,
  RULES_START,
  hasRuleTable,
  parseGateConfig,
  renderRules,
  ruleTableRow,
} from "@aletha/core";
import type { GateConfig, RuleRow } from "@aletha/core";
import { inspect } from "./files.ts";

const AGENTS = "AGENTS.md";

/** Whether the `AGENTS.md` that is there holds the block; null without a regular file. */
export function presentRuleTable(root: string): boolean | null {
  const entry = inspect(root, AGENTS);
  return entry.kind === "file" ? hasRuleTable(entry.text) : null;
}

/** The checks of the gate config that is there; null without one the reader accepts. */
function presentChecks(root: string): GateConfig["checks"] | null {
  const entry = inspect(root, GATE_CONFIG_PATH);
  if (entry.kind !== "file") return null;
  try {
    return parseGateConfig(JSON.parse(entry.text)).checks;
  } catch (error) {
    // The plan of the gate config itself refuses a file its reader does not accept.
    if (!(error instanceof SyntaxError || error instanceof GateConfigError)) throw error;
    return null;
  }
}

/**
 * The ids of `planned` that the gate config at `root` has when it is kept: a rule names no row
 * that is not there, and a row the repository added changes no text. All of them without one.
 */
export function keptRows(root: string, planned: readonly string[]): readonly string[] {
  const present = presentChecks(root);
  return present === null
    ? planned
    : planned.filter((id) => present.some((check) => check.id === id));
}

/** The rules Aletha's own rows and hooks enforce, in the order of the table. */
const RULES: readonly { readonly rule: string; readonly rows: readonly string[] }[] = [
  {
    rule: "No file gets a new violation of a guardrail rule; `.aletha/baseline.json` only shrinks",
    rows: ["ratchet-exec", "ratchet"],
  },
  {
    rule: "Electron's main process, preload script and page import each other only as its process model allows",
    rows: ["boundaries"],
  },
  { rule: "Skills load in every harness", rows: ["skills"] },
  { rule: "Corrections are recorded with their source", rows: ["corrections"] },
  {
    rule: "Every rule names an enforcer that exists, or waits in the correction queue",
    rows: ["rule-table"],
  },
  {
    rule: "The feature map says what the code does, and changes with it",
    rows: ["feature-map", "map-drift"],
  },
  { rule: "A ticket branch comes with a proof captured on its code", rows: ["evidence"] },
];

/** The table's rows: the repository's own checks, Aletha's rules whose rows are there, the hook's. */
function rulesOf(ids: readonly string[], stopHook: boolean): RuleRow[] {
  const known = new Set(RULES.flatMap(({ rows }) => rows));
  const rules = [
    {
      rule: "The repository's own checks pass",
      tokens: ids.filter((id) => !known.has(id)).map((id) => `gate:${id}`),
    },
    ...RULES.map(({ rule, rows }) => ({
      rule,
      tokens: rows.filter((id) => ids.includes(id)).map((id) => `gate:${id}`),
    })),
    {
      rule: "A session on a ticket branch ends only on a green gate",
      tokens: stopHook ? ["hook:stop"] : [],
    },
  ];
  return rules
    .filter(({ tokens }) => tokens.length > 0)
    .map(({ rule, tokens }) => ({
      rule,
      class: null,
      enforcers: tokens.map((token) => `\`${token}\``).join(" "),
    }));
}

/** The block with one row per rule that a row of `ids` or the stop hook enforces. */
export function ruleTableBlock(ids: readonly string[], stopHook: boolean): string[] {
  const facts = {
    gateIds: new Set(ids),
    jobs: new Set<string>(),
    hooks: new Set(stopHook ? ["stop"] : []),
    isFile: () => false,
  };
  return [RULES_START, "", ...renderRules(rulesOf(ids, stopHook), facts), "", RULES_END];
}

/**
 * The next step of a repository whose `AGENTS.md` has the block while the gate config it keeps
 * lacks the row; none otherwise.
 */
export function ruleTableStep(root: string, cli: string): (readonly [string, ...string[]])[] {
  const checks = presentChecks(root);
  const has = checks?.some((check) => "use" in check && check.use === "aletha/rule-table");
  if (presentRuleTable(root) !== true || has !== false) return [];
  return [
    [
      `${AGENTS} holds the enforcement table, but no check of ${GATE_CONFIG_PATH} keeps it current. init keeps your file; add this row to its checks:`,
      JSON.stringify(ruleTableRow(cli)),
    ],
  ];
}
