// `aletha factory run`: the step of an agent run that has the agent and no token
// (docs/architecture/factory.md, "The agent runner").
import { createHash } from "node:crypto";
import { closeSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { GATE_CONFIG_PATH, auditLine, openRuns } from "@aletha/core";
import type { AgentAutomation, AuditEntry, RunKey } from "@aletha/core";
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
import { refuseCredentials } from "./credentials.ts";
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

/** The files of a run, each a different one, with the result removed and result and log writable. */
function openFiles(options: RunOptions, cwd: string) {
  const [brief, result] = [resolve(cwd, options.brief), resolve(cwd, options.result)];
  const log = options.log === undefined ? null : resolve(cwd, options.log);
  if (new Set([brief, result, log]).size < 3) {
    refuse("factory run: --brief, --result and --log must be different files");
  }
  try {
    rmSync(result, { force: true });
    for (const file of log === null ? [result] : [result, log]) closeSync(openSync(file, "a"));
    rmSync(result);
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error)) throw error;
    refuse(`factory run: cannot write --result or --log: ${error.message}`);
  }
  return { brief, result, log };
}

/**
 * The recorded admission this run uses up: the first open `intended` line of `key` no run in this
 * repository has claimed. The claim is a ref git creates only when it is not there, so an admission
 * starts one run, also when two are started at once.
 */
function claimAdmission(key: RunKey, context: FactoryContext): AuditEntry {
  const { cwd, env } = context;
  const open = openRuns(readAuditLog(context), key, context.now().toISOString().slice(0, 10));
  const commit = key.head ?? "";
  const claimed = open.find((entry) => {
    const id = createHash("sha256").update(auditLine(entry)).digest("hex");
    const ref = `refs/aletha/admissions/${id}`;
    const claim = gitRun(["update-ref", ref, commit, commit.replace(/./g, "0")], cwd, env);
    if (claim.ok) return true;
    if (gitRun(["rev-parse", "--verify", "--quiet", ref], cwd, env).ok) return false;
    return refuse(`factory run: cannot claim the admission: ${claim.stderr.trim()}`);
  });
  if (claimed !== undefined) return claimed;
  const { automation, subject, run } = key;
  const today = run === "local" ? " of today" : "";
  const missing = `the audit log has no open \`intended\` line${today} of ${automation} ${subject} in run ${run} for ${commit}`;
  return refuse(
    `factory run: ${open.length === 0 ? missing : "every admission of this run already started an agent"}`,
    `fix: aletha factory admit ${automation} --subject ${subject}, then fetch the log again`,
  );
}

/**
 * Runs the agent of `name` and writes the result file. Refuses, before anything starts, without
 * an unused `intended` line that `factory admit` wrote for this run and the commit checked out
 * here: no record, no action. Exit 0 when the branch passed.
 */
export async function runRun(
  name: AgentAutomation,
  options: RunOptions,
  context: FactoryContext,
): Promise<number> {
  const { cwd, env } = context;
  const files = openFiles(options, cwd);
  refuseCredentials(context);
  const { agent, budget } = agentRunSettings(cwd, name);
  const { policy } = readFactoryPolicy(cwd);
  refuseJudge(context);
  const brief = briefText(files.brief);
  const base = headCommit(cwd, env);
  const key = { run: runId(env), automation: name, subject: options.subject, head: base };
  const admitted = claimAdmission(key, context);
  const result = await runAgent({
    automation: name,
    subject: key.subject,
    run: key.run,
    brief,
    checkout: cwd,
    base,
    branch: branchOf(admitted, context.now(), policy.branchPrefix),
    agent,
    limit: budget.perRunTokens,
    policy,
    env,
    log: files.log,
  });
  writeFileSync(files.result, `${JSON.stringify(result, null, 2)}\n`);
  const used = `${String(result.tokens ?? "unknown")} tokens, ${String(result.minutes)} minutes`;
  context.log(`${result.failure ?? "passed"}: ${result.reason} (${result.branch}; ${used})`);
  return result.failure === null ? 0 : 1;
}
