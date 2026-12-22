import { z } from "zod";
import { issueLines } from "./github-snapshot.ts";

// `.aletha/automations.json`: which automations of the factory are on, the agent they start and
// its token budget (docs/architecture/factory.md, "The automations file"). Pure.

export const AUTOMATIONS_PATH = ".aletha/automations.json";

export const AUTOMATION_NAMES = [
  "merge",
  "watch",
  "revert",
  "maps",
  "cleanup",
  "signals",
  "fuzz",
] as const;
export type AutomationName = (typeof AUTOMATION_NAMES)[number];

/** The automations that hand work to an agent: on, they need `agent` and `budget`. */
export const AGENT_AUTOMATIONS = ["maps", "cleanup", "signals", "fuzz"] as const;
export type AgentAutomation = (typeof AGENT_AUTOMATIONS)[number];

/** The names whose values steer git, Aletha or the runner, or are credentials no agent may hold. */
const WITHHELD = /^(?:GITHUB|GH|ACTIONS|GIT|ALETHA|SLACK|SENTRY|LINEAR)_/i;
/** GitHub ends a job on its own runners after 6 hours. */
const MAX_TIMEOUT_MINUTES = 360;

const COMMAND_MESSAGE =
  'expected an argument list such as ["claude", "-p"], one argument per entry, never a shell line';

const argument = z.string().regex(/^[^\0]+$/, "expected a non-empty argument");

const agentSchema = z.strictObject({
  command: z
    .array(argument, { error: COMMAND_MESSAGE })
    .min(1, COMMAND_MESSAGE)
    .refine(([program]) => program === undefined || !/\s/.test(program), COMMAND_MESSAGE),
  timeoutMinutes: z.int().min(1).max(MAX_TIMEOUT_MINUTES),
  env: z
    .array(
      z
        .string()
        .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "expected the name of an environment variable")
        .refine((name) => !WITHHELD.test(name), "is never passed to an agent"),
    )
    .optional(),
});

const tokens = z.int().positive();
const budgetSchema = z.strictObject({ perRunTokens: tokens, perDayTokens: tokens });

const settingsSchema = z.strictObject({
  enabled: z.boolean(),
  budget: budgetSchema.partial().optional(),
});

const automationsSchema = z
  .strictObject({
    schema: z.literal(1),
    paused: z.boolean().optional(),
    agent: agentSchema.optional(),
    budget: budgetSchema.optional(),
    // One entry per name, so that an automation can get keys of its own (`signals.sources`, #1233).
    automations: z.strictObject({
      merge: settingsSchema.optional(),
      watch: settingsSchema.optional(),
      revert: settingsSchema.optional(),
      maps: settingsSchema.optional(),
      cleanup: settingsSchema.optional(),
      signals: settingsSchema.optional(),
      fuzz: settingsSchema.optional(),
    }),
  })
  .superRefine((config, ctx) => {
    for (const { path, message } of [...agentProblems(config), ...budgetProblems(config)]) {
      ctx.addIssue({ code: "custom", path, message });
    }
  });

export type Automations = z.infer<typeof automationsSchema>;
export type AgentSettings = z.infer<typeof agentSchema>;
/** At most this many tokens in one run and in one UTC day. */
export type AgentBudget = z.infer<typeof budgetSchema>;

/** An automation's own budget: the keys it lowers. */
type OwnBudget = { readonly [Key in keyof AgentBudget]?: number | undefined };

interface Problem {
  readonly path: string[];
  readonly message: string;
}

/** `agent` and `budget` missing although an automation that starts an agent is on. */
function agentProblems(config: Automations): Problem[] {
  const name = AGENT_AUTOMATIONS.find((key) => config.automations[key]?.enabled === true);
  if (name === undefined) return [];
  const message = `required: automations.${name} is on and starts an agent`;
  return (["agent", "budget"] as const)
    .filter((key) => config[key] === undefined)
    .map((key) => ({ path: [key], message }));
}

/** The keys of an automation's own budget that raise the common one. */
function raisedKeys(name: AutomationName, own: OwnBudget, common: AgentBudget) {
  return (["perRunTokens", "perDayTokens"] as const).flatMap((key): Problem[] => {
    if ((own[key] ?? 0) <= common[key]) return [];
    const message = `must not raise the common budget of ${String(common[key])}`;
    return [{ path: ["automations", name, "budget", key], message }];
  });
}

const tooSmallDay = ({ perRunTokens, perDayTokens }: AgentBudget) =>
  perRunTokens > perDayTokens
    ? [`one run (${String(perRunTokens)}) does not fit into the day (${String(perDayTokens)})`]
    : [];

function budgetProblems(config: Automations): Problem[] {
  const { budget: common } = config;
  const whole = common === undefined ? [] : tooSmallDay(common);
  const problems: Problem[] = whole.map((message) => ({ path: ["budget"], message }));
  for (const name of AUTOMATION_NAMES) {
    const own = config.automations[name]?.budget;
    if (own === undefined) continue;
    const path = ["automations", name, "budget"];
    if (common === undefined) {
      problems.push({ path, message: "needs the common budget, which it can only lower" });
      continue;
    }
    const raised = raisedKeys(name, own, common);
    // A day that is too small is named once: at the common budget, or at the key that raised it.
    const known = whole.length + raised.length > 0;
    const day = known ? [] : tooSmallDay(lowered(common, own));
    problems.push(...raised, ...day.map((message) => ({ path, message })));
  }
  return problems;
}

const lowered = (common: AgentBudget, own: OwnBudget | undefined): AgentBudget => ({
  perRunTokens: own?.perRunTokens ?? common.perRunTokens,
  perDayTokens: own?.perDayTokens ?? common.perDayTokens,
});

/** Invalid automations file; `issues` holds one `<dotted.key.path>: <message>` line per problem. */
export class AutomationsError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(issues.join("\n"));
    this.name = "AutomationsError";
    this.issues = issues;
  }
}

/** Validates parsed JSON; throws an `AutomationsError` naming each key. */
export function parseAutomations(input: unknown): Automations {
  const result = automationsSchema.safeParse(input);
  if (result.success) return result.data;
  throw new AutomationsError(issueLines(result.error.issues));
}

/** The token budget of `name`: the common one, lowered by its own; null when the file has none. */
export function automationBudget(config: Automations, name: AutomationName): AgentBudget | null {
  if (config.budget === undefined) return null;
  return lowered(config.budget, config.automations[name]?.budget);
}

/** Whether an automation may act, and with what: `agent` and `budget` are null where unset. */
export type AutomationState =
  | { readonly state: "off" | "paused" }
  | {
      readonly state: "on";
      readonly agent: AgentSettings | null;
      readonly budget: AgentBudget | null;
    };

/** The state of `name` in `config`; null is a repository without the file: everything is off. */
export function automation(config: Automations | null, name: AutomationName): AutomationState {
  if (config?.automations[name]?.enabled !== true) return { state: "off" };
  if (config.paused === true) return { state: "paused" };
  return { state: "on", agent: config.agent ?? null, budget: automationBudget(config, name) };
}
