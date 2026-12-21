// `aletha factory check`: which automations are on (docs/architecture/factory.md).
import { AUTOMATIONS_PATH, AUTOMATION_NAMES, automation, automationBudget } from "@aletha/core";
import type { AutomationName, Automations } from "@aletha/core";
import { readAutomations } from "./config.ts";
import type { FactoryContext } from "./config.ts";

function stateLine(config: Automations | null, name: AutomationName): string {
  const { state } = automation(config, name);
  const budget = config === null ? null : automationBudget(config, name);
  if (state !== "on" || budget === null) return `${name}: ${state}`;
  const { perRunTokens, perDayTokens } = budget;
  return `${name}: on, at most ${String(perRunTokens)} tokens a run and ${String(perDayTokens)} a day`;
}

/** Prints one line per automation; an invalid file throws the refusal naming each problem. */
export function runCheck(path: string | undefined, context: FactoryContext): number {
  const config = readAutomations(context.cwd, path);
  if (config === null) context.log(`no ${path ?? AUTOMATIONS_PATH}: every automation is off`);
  for (const name of AUTOMATION_NAMES) context.log(stateLine(config, name));
  return 0;
}
