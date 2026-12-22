// The two steps of an agent run that hold the token: `aletha factory admit` before the job that
// runs the agent, `aletha factory settle` after it (docs/architecture/factory.md, "The agent runner").
import { lstatSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  AgentResultError,
  auditText,
  budgetLeft,
  budgetRefusal,
  parseAgentResult,
} from "@aletha/core";
import type { AgentAutomation, AgentResult, AuditEntry } from "@aletha/core";
import { auditTarget, recordAudit } from "./audit.ts";
import type { RemoteOptions } from "./audit.ts";
import { agentRunSettings, headCommit, readFactoryPolicy, runId } from "./config.ts";
import type { FactoryContext } from "./config.ts";

export interface AdmitOptions extends RemoteOptions {
  readonly subject: string;
}

export interface SettleOptions extends AdmitOptions {
  readonly result: string;
}

/** Bytes of a result file that are read. */
const RESULT_MAX = 1024 * 1024;

/** The run's line but for what happened, and the log it goes to. */
function openRecord(name: AgentAutomation, options: AdmitOptions, context: FactoryContext) {
  const { policy, sha256 } = readFactoryPolicy(context.cwd);
  const entry = {
    schema: 1 as const,
    at: context.now().toISOString(),
    run: runId(context.env),
    automation: name,
    action: "agent-run" as const,
    subject: options.subject,
    head: headCommit(context.cwd, context.env),
    level: null,
    policy: sha256,
  };
  return { entry, target: auditTarget(options, policy, context) };
}

/**
 * Admits one agent run: writes its `intended` line when the day still holds a whole run, else a
 * `refuse` line with the numbers. Exit 0 only when the run may start.
 */
export async function runAdmit(
  name: AgentAutomation,
  options: AdmitOptions,
  context: FactoryContext,
): Promise<number> {
  const { config, budget } = agentRunSettings(context.cwd, name);
  const { entry, target } = openRecord(name, options, context);
  const intended: AuditEntry = {
    ...entry,
    outcome: "intended",
    reason: `starts an agent that may use ${String(budget.perRunTokens)} tokens`,
  };
  const written = await recordAudit(target, intended, (log) => {
    const left = budgetLeft({ config, log, automation: name, on: entry.at.slice(0, 10) });
    const reason = left === null ? null : budgetRefusal(left);
    if (reason === null) return intended;
    return { ...entry, action: "refuse", outcome: "done", reason };
  });
  const line = auditText([written]).trimEnd();
  if (written.action === "refuse") {
    context.error(`refused: ${line}`);
    return 1;
  }
  context.log(`admitted: ${line}`);
  return 0;
}

/** The result file as `parseAgentResult` accepts it for this very run, or why it is not used. */
function readResult(path: string, entry: Pick<AuditEntry, "run" | "automation" | "subject">) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat === undefined) return "no result file";
  if (!stat.isFile() || stat.size > RESULT_MAX) return "the result is no regular file up to 1 MiB";
  let result: AgentResult;
  try {
    result = parseAgentResult(JSON.parse(readFileSync(path, "utf8")));
  } catch (error) {
    if (!(error instanceof SyntaxError) && !(error instanceof AgentResultError)) throw error;
    return "the result file is invalid";
  }
  const { run, automation, subject } = entry;
  const same = result.run === run && result.automation === automation && result.subject === subject;
  return same ? result : "the result file is another run's";
}

/** What the log says about a result: a fixed text, its failure code, its tokens; never its words. */
function outcomeOf(
  result: AgentResult | string,
): Pick<AuditEntry, "outcome" | "reason" | "tokens"> {
  if (typeof result === "string") return { outcome: "failed", reason: `agent run: ${result}` };
  const tokens = result.tokens === null ? {} : { tokens: result.tokens };
  if (result.failure === null) {
    return { outcome: "done", reason: "agent run passed the gate", ...tokens };
  }
  return { outcome: "failed", reason: `agent run: ${result.failure}`, ...tokens };
}

/**
 * Records how the run ended. The result file comes from the job that ran the agent, so it is
 * untrusted. Without a usable one the run is recorded as failed and counts with its whole budget.
 * Exit 0 when the outcome is recorded, whatever it is.
 */
export async function runSettle(
  name: AgentAutomation,
  options: SettleOptions,
  context: FactoryContext,
): Promise<number> {
  const { entry, target } = openRecord(name, options, context);
  const result = readResult(resolve(context.cwd, options.result), entry);
  const written = await recordAudit(target, { ...entry, ...outcomeOf(result) });
  context.log(`settled: ${auditText([written]).trimEnd()}`);
  return 0;
}
