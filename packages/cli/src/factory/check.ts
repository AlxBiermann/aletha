// `aletha factory check`: which automations are on (docs/architecture/factory.md).
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import {
  AUTOMATIONS_PATH,
  AUTOMATION_NAMES,
  FACTORY_WORKFLOWS,
  automation,
  automationBudget,
  isFactoryWorkflow,
} from "@aletha/core";
import type { AutomationName, Automations } from "@aletha/core";
import { FactoryFailure, readAutomations } from "./config.ts";
import type { FactoryContext } from "./config.ts";

function stateLine(config: Automations | null, name: AutomationName): string {
  const { state } = automation(config, name);
  const budget = config === null ? null : automationBudget(config, name);
  if (state !== "on" || budget === null) return `${name}: ${state}`;
  const { perRunTokens, perDayTokens } = budget;
  return `${name}: on, at most ${String(perRunTokens)} tokens a run and ${String(perDayTokens)} a day`;
}

/** The line for an automation that is on and whose rendered workflow is not in the repository. */
function missingWorkflow(config: Automations | null, name: AutomationName, cwd: string): string[] {
  if (automation(config, name).state !== "on" || !isFactoryWorkflow(name)) return [];
  const { path } = FACTORY_WORKFLOWS[name];
  if (existsSync(resolve(cwd, path))) return [];
  return [`${name}: nothing runs it: no ${path} (print it with aletha factory workflow ${name})`];
}

/**
 * Prints one line per automation, and one more when it is on and its workflow is missing.
 * An invalid file throws the refusal naming each problem, and so
 * does a missing one that was named: only the repository's own file may be absent.
 */
export function runCheck(path: string | undefined, context: FactoryContext): number {
  const config = readAutomations(context.cwd, path);
  if (config === null && path !== undefined) {
    throw new FactoryFailure(`factory check: no file ${path}`);
  }
  if (config === null) context.log(`no ${AUTOMATIONS_PATH}: every automation is off`);
  for (const name of AUTOMATION_NAMES) {
    context.log(stateLine(config, name));
    for (const line of missingWorkflow(config, name, context.cwd)) context.log(line);
  }
  return 0;
}
