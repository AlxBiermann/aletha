// What the commands of `aletha factory` read before they do anything: the automations file, the
// policy, the commit they stand on and the Actions run they are part of
// (docs/architecture/factory.md).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  AGENT_AUTOMATIONS,
  AUTOMATIONS_PATH,
  AuditLogError,
  AutomationsError,
  automation,
  gitEnv,
  parseAutomations,
} from "@aletha/core";
import type {
  AgentAutomation,
  AgentBudget,
  AgentSettings,
  Automations,
  Policy,
} from "@aletha/core";
import { InvalidArgumentError } from "commander";
import { GithubFailure, RateLimited, pause } from "../github/index.ts";
import type { FetchFn } from "../github/index.ts";
import { DEFAULT_POLICY_PATH, readPolicyFile } from "../policy/index.ts";

/** What a command reads besides its options; tests pass a stub `fetch` and a fixed clock. */
export interface FactoryContext {
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly fetch: FetchFn;
  readonly now: () => Date;
  /** Waits `ms` before a call to GitHub is made again. */
  readonly wait: (ms: number) => Promise<void>;
  readonly log: (line: string) => void;
  readonly error: (line: string) => void;
}

export function defaultContext(): FactoryContext {
  return {
    cwd: process.cwd(),
    env: process.env,
    fetch: (url, init) => fetch(url, init),
    now: () => new Date(),
    wait: pause,
    log: (line) => {
      console.log(line);
    },
    error: (line) => {
      console.error(line);
    },
  };
}

/** A refusal: the lines to print; the command exits 1. */
export class FactoryFailure extends Error {
  readonly lines: readonly string[];

  constructor(...lines: string[]) {
    super(lines.join("\n"));
    this.name = "FactoryFailure";
    this.lines = lines;
  }
}

function refusalLines(error: unknown): readonly string[] | null {
  if (error instanceof FactoryFailure || error instanceof GithubFailure) return error.lines;
  if (error instanceof RateLimited) return [`factory: ${error.message}; not retried`];
  if (error instanceof AuditLogError) {
    return ["factory: the audit log is invalid:", ...error.issues.map((issue) => `  ${issue}`)];
  }
  return null;
}

/** Runs `command` and returns its exit code; a refusal is printed and is exit 1. */
export async function reported(
  context: FactoryContext,
  command: () => number | Promise<number>,
): Promise<number> {
  try {
    return await command();
  } catch (error) {
    const lines = refusalLines(error);
    if (lines === null) throw error;
    for (const line of lines) context.error(line);
    return 1;
  }
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw new FactoryFailure(
      `factory: cannot read ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** Bytes of a file from another job that are read. */
const RESULT_MAX = 1024 * 1024;

/**
 * The JSON of a result file another job wrote, or why it is not used. The file is untrusted: only a
 * regular file of a bounded size is read, never a link.
 */
export function readResultFile(path: string): { json: unknown } | { problem: string } {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat === undefined) return { problem: "no result file" };
  if (!stat.isFile() || stat.size > RESULT_MAX) {
    return { problem: "the result is no regular file up to 1 MiB" };
  }
  try {
    return { json: JSON.parse(readFileSync(path, "utf8")) };
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return { problem: "the result file is invalid" };
  }
}

/**
 * The automations file of the repository at `cwd`; null when there is none, which is every
 * automation off. A file that is there and cannot be used is a refusal, never off.
 */
export function readAutomations(cwd: string, path = AUTOMATIONS_PATH): Automations | null {
  const text = readText(resolve(cwd, path));
  if (text === null) return null;
  const invalid = (issues: readonly string[]) =>
    new FactoryFailure(`automations invalid: ${path}`, ...issues.map((issue) => `  ${issue}`));
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw invalid(["(root): not JSON"]);
  }
  try {
    return parseAutomations(json);
  } catch (error) {
    if (!(error instanceof AutomationsError)) throw error;
    throw invalid(error.issues);
  }
}

/** The settings an agent run starts with; refused when `name` is off or everything is paused. */
export function agentRunSettings(
  cwd: string,
  name: AgentAutomation,
): { config: Automations; agent: AgentSettings; budget: AgentBudget } {
  const config = readAutomations(cwd);
  const state = automation(config, name);
  if (config === null || state.state !== "on") {
    throw new FactoryFailure(`factory: ${name} is ${state.state} in ${AUTOMATIONS_PATH}`);
  }
  const { agent, budget } = state;
  // The schema refuses an automation that is on, starts an agent and lacks one of them.
  if (agent === null || budget === null) {
    throw new FactoryFailure(`factory: ${name} has no agent or budget in ${AUTOMATIONS_PATH}`);
  }
  return { config, agent, budget };
}

/** The policy at `cwd` and the sha256 of its file, which every line of the audit log names. */
export function readFactoryPolicy(cwd: string): { policy: Policy; sha256: string } {
  const path = resolve(cwd, DEFAULT_POLICY_PATH);
  const read = readPolicyFile(path);
  if ("problems" in read) {
    const problems = read.problems.map((problem) => `  ${problem}`);
    throw new FactoryFailure(`policy invalid: ${DEFAULT_POLICY_PATH}`, ...problems);
  }
  const sha256 = createHash("sha256").update(readFileSync(path)).digest("hex");
  return { policy: read.policy, sha256 };
}

/** How a git command ended. */
export interface GitRun {
  readonly ok: boolean;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * Git in `cwd`, whatever its exit, without the caller's redirects (`GIT_DIR`), without hooks and
 * file system monitors of the repository and without fetching a missing object. An agent can write
 * replace refs and grafts into the repository it shares: neither may change what is read.
 */
export function gitRun(args: readonly string[], cwd: string, env: NodeJS.ProcessEnv): GitRun {
  const settings = ["core.hooksPath=/dev/null", "core.fsmonitor=false"];
  // Naming a graft file makes git warn that grafts are deprecated.
  settings.push("advice.graftFileDeprecated=false");
  const safe = settings.flatMap((setting) => ["-c", setting]);
  const result = spawnSync("git", [...safe, ...args], {
    cwd,
    env: {
      ...gitEnv(env),
      GIT_NO_REPLACE_OBJECTS: "1",
      GIT_GRAFT_FILE: "/dev/null",
      GIT_NO_LAZY_FETCH: "1",
    },
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.error) throw new FactoryFailure(`factory: cannot run git: ${result.error.message}`);
  return { ok: result.status === 0, stdout: result.stdout, stderr: result.stderr };
}

/** The output of a git command that must succeed. */
export function gitOut(args: readonly string[], cwd: string, env: NodeJS.ProcessEnv): string {
  const { ok, stdout, stderr } = gitRun(args, cwd, env);
  if (ok) return stdout;
  const cause = stderr.trim().split("\n")[0] ?? "";
  throw new FactoryFailure(`factory: \`git ${args.join(" ")}\` failed: ${cause}`);
}

export function headCommit(cwd: string, env: NodeJS.ProcessEnv): string {
  return gitOut(["rev-parse", "--verify", "HEAD^{commit}"], cwd, env).trim();
}

/** `<run id>.<attempt>` in GitHub Actions, else `local`. */
export function runId(env: NodeJS.ProcessEnv): string {
  const { GITHUB_ACTIONS: actions, GITHUB_RUN_ID: id, GITHUB_RUN_ATTEMPT: attempt } = env;
  if (actions !== "true") return "local";
  if (id !== undefined && attempt !== undefined) return `${id}.${attempt}`;
  throw new FactoryFailure("factory: GITHUB_RUN_ID and GITHUB_RUN_ATTEMPT are not set");
}

/** The argument `<automation>` of the commands that run an agent. */
export function agentAutomationArg(value: string): AgentAutomation {
  const name = AGENT_AUTOMATIONS.find((known) => known === value);
  if (name !== undefined) return name;
  throw new InvalidArgumentError(`one of ${AGENT_AUTOMATIONS.join(", ")}`);
}
