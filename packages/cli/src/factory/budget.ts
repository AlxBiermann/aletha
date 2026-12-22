// `aletha factory budget`: what the agent runs of a day used (docs/architecture/factory.md, "Budgets").
import { AGENT_AUTOMATIONS, AUTOMATIONS_PATH, budgetLeft } from "@aletha/core";
import type { BudgetLeft } from "@aletha/core";
import { FactoryFailure, readAutomations } from "./config.ts";
import type { FactoryContext } from "./config.ts";
import { readAuditLog } from "./log.ts";

function budgetLine({ automation, limit, used, left }: BudgetLeft): string {
  const shared = left < limit - used ? " (the common day budget has no more)" : "";
  return `${automation}: limit ${String(limit)}, used ${String(used)}, left ${String(left)}${shared}`;
}

/** Prints the UTC day `day` (default: today), one line per automation that runs an agent. */
export function runBudget(day: string | undefined, context: FactoryContext): number {
  const config = readAutomations(context.cwd);
  if (config?.budget === undefined) {
    throw new FactoryFailure(`factory: no budget in ${AUTOMATIONS_PATH}`);
  }
  const log = readAuditLog(context);
  const on = day ?? context.now().toISOString().slice(0, 10);
  context.log(`tokens on ${on} (UTC)`);
  for (const automation of AGENT_AUTOMATIONS) {
    const left = budgetLeft({ config, log, automation, on });
    if (left !== null) context.log(budgetLine(left));
  }
  return 0;
}
