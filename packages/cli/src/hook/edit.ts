import { GATE_CONFIG_PATH } from "@aletha/core";
import type { GateConfig } from "@aletha/core";
import { GateRefusal, readGateConfig, runGate } from "../gate/index.ts";
import { hookObject } from "./codecs.ts";
import { capReport } from "./reason.ts";

// `aletha hook edit`: PRD J2 step 3, format and lint after every edit. A harness calls it after a
// tool changed files; it runs the `edit` rows of the gate config over those files (`gate run
// --edited`) and answers with their findings as context. It never blocks: the edit has happened.

/** The harnesses `aletha hook edit --harness` speaks to. */
export const EDIT_HARNESSES = ["claude", "omp"] as const;
export type EditHarness = (typeof EDIT_HARNESSES)[number];

/** The first line of the context a red run hands the agent. */
export const EDIT_HEADER = "aletha: format and lint on the files you just edited";

/** Seconds an edit run may take unless `--budget` says otherwise. */
export const EDIT_BUDGET_SECONDS = 20;

/** One harness's post-edit contract: the edited paths in its stdin, the findings as its stdout. */
interface EditCodec {
  /** The paths the tool edited; none when it failed, edited nothing, or is another tool. */
  readonly parse: (stdin: string) => readonly string[];
  /** The context for the agent (`null`: nothing to say) as the harness reads it. */
  readonly render: (context: string | null) => string;
}

/** `value` as a record when it is a plain object (parsed JSON), else `{}`; no field is trusted. */
function objectOf(value: unknown): Readonly<Record<string, unknown>> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value));
}

/** `value[key]` of an object `value` when it is a non-empty string; else none. */
function stringAt(value: unknown, key: string): string[] {
  const field = objectOf(value)[key];
  return typeof field === "string" && field !== "" ? [field] : [];
}

/** The tools of Claude Code that write files, and the input key that names the file. */
const CLAUDE_PATH_KEYS: Readonly<Record<string, string>> = {
  Write: "file_path",
  Edit: "file_path",
  MultiEdit: "file_path",
  NotebookEdit: "notebook_path",
};

/**
 * Claude Code's `PostToolUse` (https://code.claude.com/docs/en/hooks): `tool_name`, the path in
 * `tool_input`; a failed call's `tool_response` is the error text, a string, and edits nothing.
 * Context goes in `hookSpecificOutput.additionalContext`; no output says nothing.
 */
const claude: EditCodec = {
  parse(stdin) {
    const input = hookObject(stdin);
    const key = typeof input.tool_name === "string" ? CLAUDE_PATH_KEYS[input.tool_name] : undefined;
    if (key === undefined || typeof input.tool_response === "string") return [];
    return stringAt(input.tool_input, key);
  },
  render: (context) =>
    context === null
      ? ""
      : `${JSON.stringify({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: context } })}\n`,
};

/** The tools of omp that write files. */
const OMP_EDIT_TOOLS: readonly string[] = ["edit", "write", "ast_edit"];

/**
 * omp's `tool_result` event as `.omp/hooks/pre/aletha.ts` passes it on: `toolName`, `isError`,
 * and the paths in `input.path` and `input.paths`. Context is `{ additionalContext }`; `{}` says
 * nothing.
 */
const omp: EditCodec = {
  parse(stdin) {
    const input = hookObject(stdin);
    const tool = input.toolName;
    if (typeof tool !== "string" || !OMP_EDIT_TOOLS.includes(tool) || input.isError === true) {
      return [];
    }
    const args = input.input;
    const listed = objectOf(args).paths;
    const paths = Array.isArray(listed)
      ? listed.filter((path): path is string => typeof path === "string" && path !== "")
      : [];
    return [...new Set([...stringAt(args, "path"), ...paths])];
  },
  render: (context) =>
    `${JSON.stringify(context === null ? {} : { additionalContext: context })}\n`,
};

/** The post-edit codec of each harness. */
export const EDIT_CODECS: Readonly<Record<EditHarness, EditCodec>> = { claude, omp };

export interface EditHookOptions {
  readonly harness: EditHarness;
  readonly stdin: string;
  /** Where the config resolves and the checks run. Default: the process's working directory. */
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  /** The gate config, relative to `cwd`. Default: `.aletha/gate.json`. */
  readonly config?: string;
  /** Seconds the run may take. Default: `EDIT_BUDGET_SECONDS`. */
  readonly budgetSeconds?: number;
}

/** True when a row of `config` has an `edit` command, so an edit run has something to run. */
function hasEditRow(config: GateConfig): boolean {
  return config.checks.some((check) => !("use" in check) && check.edit !== undefined);
}

/** The context of a red run: the header, the capped report, and the rows the budget cut off. */
function contextOf(report: string, outOfBudget: readonly string[] | undefined): string {
  const unfinished =
    outOfBudget === undefined ? [] : [`not finished within the budget: ${outOfBudget.join(", ")}`];
  return [EDIT_HEADER, capReport(report), ...unfinished].join("\n");
}

/**
 * The context of the `edit` rows over `edited`, or null when there is nothing to say: no `edit`
 * row in the config (decided before anything runs) or a green run. Throws a `GateRefusal` for a
 * missing or invalid config and a refused run.
 */
async function editContext(
  options: EditHookOptions,
  edited: readonly string[],
  runner: typeof runGate,
): Promise<string | null> {
  const cwd = options.cwd ?? process.cwd();
  const configPath = options.config ?? GATE_CONFIG_PATH;
  if (!hasEditRow(readGateConfig(configPath, cwd))) return null;
  const budgetSeconds = options.budgetSeconds ?? EDIT_BUDGET_SECONDS;
  const run = { cwd, edited, budgetSeconds, ...(options.env ? { env: options.env } : {}) };
  const { report, green, outOfBudget } = await runner(configPath, run);
  return green ? null : contextOf(report, outOfBudget);
}

/**
 * Runs the `edit` rows of the gate config over the files the harness's post-edit event names and
 * returns the hook's stdout and stderr. Silent (the codec's empty answer) when the event names no
 * file, the config has no `edit` row, or the run is green; a config that is missing or invalid,
 * or a refused run, is silent too with one line on stderr naming the cause. Never rejects for a
 * gate refusal and never blocks.
 */
export async function editHook(
  options: EditHookOptions,
  runner: typeof runGate = runGate,
): Promise<{ stdout: string; stderr: string }> {
  const codec = EDIT_CODECS[options.harness];
  const edited = codec.parse(options.stdin);
  if (edited.length === 0) return { stdout: codec.render(null), stderr: "" };
  try {
    return { stdout: codec.render(await editContext(options, edited, runner)), stderr: "" };
  } catch (error) {
    if (!(error instanceof GateRefusal)) throw error;
    return { stdout: codec.render(null), stderr: `aletha hook edit: ${error.message}\n` };
  }
}
