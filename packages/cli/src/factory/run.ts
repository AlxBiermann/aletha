// `aletha factory run`: the step of an agent run that has the agent and no token
// (docs/architecture/factory.md, "The agent runner").
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { GATE_CONFIG_PATH, openRun } from "@aletha/core";
import type { AgentAutomation, AuditEntry } from "@aletha/core";
import { GateRefusal, readGateConfig } from "../gate/index.ts";
import {
  FactoryFailure,
  agentRunSettings,
  gitOut,
  gitRun,
  headCommit,
  readFactoryPolicy,
  runId,
} from "./config.ts";
import type { FactoryContext } from "./config.ts";
import { readAuditLog } from "./log.ts";
import { runAgent } from "./run-agent.ts";

export interface RunOptions {
  readonly subject: string;
  readonly brief: string;
  readonly result: string;
  readonly log?: string | undefined;
}

function refuse(...lines: string[]): never {
  throw new FactoryFailure(...lines);
}

/** Refuses a job that holds a GitHub token: a process of the same user can read it. */
function refuseTokens({ cwd, env }: FactoryContext): void {
  const held = ["GITHUB_TOKEN", "GH_TOKEN"].filter((name) => (env[name] ?? "") !== "");
  if (held.length > 0) {
    refuse(`factory run: ${held.join(" and ")} is set; a job that runs an agent holds no token`);
  }
  const header = ["config", "--name-only", "--get-regexp", String.raw`^http\..*\.extraheader$`];
  if (gitRun(header, cwd, env).ok) {
    refuse(
      "factory run: the git config holds credentials (http.<url>.extraheader)",
      "fix: check out with `persist-credentials: false`",
    );
  }
}

/** Refuses a checkout that cannot judge: changed tracked files, or a gate config that is unusable. */
function refuseJudge({ cwd, env }: FactoryContext): void {
  if (gitOut(["status", "--porcelain", "--untracked-files=no"], cwd, env) !== "") {
    refuse("factory run: the checkout has changed files; its gate config judges the agent");
  }
  try {
    readGateConfig(GATE_CONFIG_PATH, cwd);
  } catch (error) {
    if (!(error instanceof GateRefusal)) throw error;
    refuse(`factory run: ${error.message}`);
  }
}

/** A new branch: the ticket's when the subject is an issue, else the automation's own. */
function branchOf(
  entry: Pick<AuditEntry, "automation" | "subject" | "run">,
  at: Date,
  prefix: string,
) {
  const { automation, subject, run } = entry;
  const time = at.toISOString().replace(/\D/g, "").slice(0, 14);
  const id = run === "local" ? `local-${time}` : run.replace(".", "-");
  if (!subject.startsWith("#")) return `aletha/${automation}-${id}`;
  return `${prefix}${subject.slice(1)}-${automation}-${id}`;
}

function briefText(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    return refuse(`factory run: no brief: ${error instanceof Error ? error.message : path}`);
  }
}

/**
 * Runs the agent of `name` and writes the result file. Refuses, before anything starts, without
 * the `intended` line `factory admit` wrote for this run and the commit checked out here: no
 * record, no action. Exit 0 when the branch passed.
 */
export async function runRun(
  name: AgentAutomation,
  options: RunOptions,
  context: FactoryContext,
): Promise<number> {
  const { cwd, env } = context;
  const resultFile = resolve(cwd, options.result);
  rmSync(resultFile, { force: true });
  refuseTokens(context);
  const { agent, budget } = agentRunSettings(cwd, name);
  const { policy } = readFactoryPolicy(cwd);
  refuseJudge(context);
  const { subject } = options;
  const run = runId(env);
  const base = headCommit(cwd, env);
  const admitted = openRun(readAuditLog(context), { run, automation: name, subject });
  if (admitted?.head !== base) {
    refuse(
      `factory run: the audit log has no open \`intended\` line of ${name} ${subject} in run ${run} for ${base}`,
      `fix: aletha factory admit ${name} --subject ${subject}, then fetch the log again`,
    );
  }
  const result = await runAgent({
    automation: name,
    subject,
    run,
    brief: briefText(resolve(cwd, options.brief)),
    checkout: cwd,
    base,
    branch: branchOf(admitted, context.now(), policy.branchPrefix),
    agent,
    limit: budget.perRunTokens,
    policy,
    env,
    log: options.log === undefined ? null : resolve(cwd, options.log),
  });
  writeFileSync(resultFile, `${JSON.stringify(result, null, 2)}\n`);
  const used = `${String(result.tokens ?? "unknown")} tokens, ${String(result.minutes)} minutes`;
  context.log(`${result.failure ?? "passed"}: ${result.reason} (${result.branch}; ${used})`);
  return result.failure === null ? 0 : 1;
}
