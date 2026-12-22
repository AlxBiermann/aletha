import type { AuditEntry } from "./audit-log.ts";
import { automationBudget } from "./automations.ts";
import type { Automations, AutomationName } from "./automations.ts";

// The token budget of the factory's agent runs, computed from the audit log
// (docs/architecture/factory.md, "Budgets"). Pure.

/** One agent run as the log tells it: its start, and its tokens once it reported them. */
interface LoggedRun {
  /** The first line of the run: `intended`, or its outcome when the log has no start of it. */
  readonly start: AuditEntry;
  readonly tokens: number | null;
  readonly open: boolean;
}

/** What identifies a run: its Actions run and attempt, automation, subject and commit. */
export type RunKey = Pick<AuditEntry, "run" | "automation" | "subject" | "head">;

const sameRun = (a: RunKey, b: RunKey): boolean =>
  a.run === b.run && a.automation === b.automation && a.subject === b.subject && a.head === b.head;

/**
 * The agent runs of `log`, by start. An outcome closes the oldest open run of its key; an outcome
 * whose start is not in the log is a run of its own, on the day of the outcome.
 */
function agentRuns(log: readonly AuditEntry[]): LoggedRun[] {
  const runs: LoggedRun[] = [];
  for (const entry of log) {
    if (entry.action !== "agent-run") continue;
    if (entry.outcome === "intended") {
      runs.push({ start: entry, tokens: null, open: true });
      continue;
    }
    const tokens = entry.tokens ?? null;
    const at = runs.findIndex((run) => run.open && sameRun(run.start, entry));
    const start = runs[at]?.start ?? entry;
    runs.splice(at === -1 ? runs.length : at, 1, { start, tokens, open: false });
  }
  return runs;
}

/**
 * The `intended` lines of the run `key` that have no outcome yet, oldest first. `local` names no
 * run of its own, so a local line is good only on the UTC day `on` whose budget it was admitted to.
 */
export function openRuns(log: readonly AuditEntry[], key: RunKey, on: string): AuditEntry[] {
  return agentRuns(log).flatMap(({ open, start }) => {
    const current = key.run !== "local" || start.at.slice(0, 10) === on;
    return open && current && sameRun(start, key) ? [start] : [];
  });
}

/** An automation's tokens on one day. `left` also respects what the other automations used. */
export interface BudgetLeft {
  readonly automation: AutomationName;
  /** The UTC day, `YYYY-MM-DD`. */
  readonly on: string;
  readonly limit: number;
  readonly used: number;
  readonly left: number;
  readonly perRun: number;
}

/**
 * What `automation` may still use on the day `on`: the smaller rest of its own day and of the
 * common one, which all automations share. A run without reported tokens counts with the whole
 * `perRunTokens` of its automation. Null when the file has no budget.
 */
export function budgetLeft(input: {
  readonly config: Automations;
  readonly log: readonly AuditEntry[];
  readonly automation: AutomationName;
  readonly on: string;
}): BudgetLeft | null {
  const { config, automation, on } = input;
  const own = automationBudget(config, automation);
  if (own === null || config.budget === undefined) return null;
  let used = 0;
  let all = 0;
  for (const { start, tokens } of agentRuns(input.log)) {
    if (start.at.slice(0, 10) !== on) continue;
    const count = tokens ?? automationBudget(config, start.automation)?.perRunTokens ?? 0;
    all += count;
    if (start.automation === automation) used += count;
  }
  const rest = Math.min(own.perDayTokens - used, config.budget.perDayTokens - all);
  const left = Math.max(0, rest);
  return { automation, on, limit: own.perDayTokens, used, left, perRun: own.perRunTokens };
}

/** Why no run may start on this budget, with the numbers; null when a whole run fits. */
export function budgetRefusal({ on, limit, left, perRun }: BudgetLeft): string | null {
  if (left >= perRun) return null;
  return `day budget: ${String(left)} of ${String(limit)} tokens left on ${on}, a run may use ${String(perRun)}`;
}
