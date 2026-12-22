import { isAbsolute, join, resolve } from "node:path";
import { GATE_CONFIG_PATH, hasEdit } from "@aletha/core";
import { GateRefusal, readGateConfig, runGate } from "../gate/index.ts";
import { decodeHookInput, hookObject } from "./codecs.ts";
import type { Harness } from "./codecs.ts";
import { localSides } from "./local.ts";
import { capReport } from "./reason.ts";

// `aletha hook edit`: PRD J2 step 3, format and lint after every edit. A harness calls it after a
// tool changed files; it runs the `edit` rows of the gate config over those files (`gate run
// --edited`) and answers with their findings as context. It never blocks: the edit has happened.

/** The first line of the context a red run hands the agent. */
export const EDIT_HEADER = "aletha: format and lint on the files you just edited";

/** Seconds an edit run may take unless `--budget` says otherwise. */
export const EDIT_BUDGET_SECONDS = 20;

/** One harness's post-edit contract: the edited paths in its stdin, the findings as its stdout. */
interface EditCodec {
  /**
   * The paths the tool edited; none when it failed, edited nothing, or is another tool. A string:
   * why an edit's event does not tell which file it was, for stderr.
   */
  readonly parse: (stdin: string | Record<string, unknown>) => readonly string[] | string;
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

/**
 * The tools of omp that write files. `ast_edit` is not one: its result is a staged preview with
 * the files unchanged, and the write that `resolve` does later emits no `ast_edit` result.
 */
const OMP_EDIT_TOOLS: readonly string[] = ["edit", "write"];

/**
 * A hashline section header `[PATH#TAG]`, and an `apply_patch` or `sloppy` file header (`Add`,
 * `Update`, `Edit`, and the `Move to` destination of a move), one per line.
 */
const PAYLOAD_PATHS =
  /^(?:\[([^\]\n#]+)#[0-9A-Za-z]{4}\]|\*\*\* (?:(?:Add|Update|Edit) File|Move to): (.+))$/gm;

/**
 * The files an edit's payload names in its own text: the `apply_patch` headers (Codex, and omp in
 * that mode), and omp's hashline headers, for an event that carries no derived `path`/`paths`.
 */
function payloadPaths(payload: unknown): string[] {
  if (typeof payload !== "string") return [];
  return [...payload.matchAll(PAYLOAD_PATHS)].flatMap(([, hashline, patch]) =>
    [hashline, patch].filter((path): path is string => path !== undefined && path.trim() !== ""),
  );
}

/** The session's working directory in an event: `cwd` when it is an absolute path, else none. */
function sessionCwd(input: Readonly<Record<string, unknown>>): string | undefined {
  const [cwd] = stringAt(input, "cwd");
  return cwd !== undefined && isAbsolute(cwd) ? cwd : undefined;
}

/**
 * omp's `tool_result` event as `.omp/hooks/pre/aletha.ts` passes it on: `toolName`, `isError`,
 * and the paths in `input.path` and `input.paths` (omp derives them for an `edit`, hooks.md),
 * else the file headers of the `input.input` payload. Relative paths resolve against `cwd`, the
 * session's working directory, when it is an absolute path; else they stay as given. Context is
 * `{ additionalContext }`; `{}` says nothing.
 */
const omp: EditCodec = {
  parse(stdin) {
    const input = hookObject(stdin);
    const tool = input.toolName;
    if (typeof tool !== "string" || !OMP_EDIT_TOOLS.includes(tool) || input.isError === true) {
      return [];
    }
    const args = objectOf(input.input);
    const listed = Array.isArray(args.paths) ? args.paths : [];
    const paths = listed.filter((path): path is string => typeof path === "string" && path !== "");
    const named = [...stringAt(args, "path"), ...paths];
    return resolved(sessionCwd(input), named.length > 0 ? named : payloadPaths(args.input));
  },
  render: (context) =>
    `${JSON.stringify(context === null ? {} : { additionalContext: context })}\n`,
};

/** `paths` against `cwd`, the event's working directory when it named an absolute one, each once. */
function resolved(cwd: string | undefined, paths: readonly string[]): string[] {
  return [...new Set(cwd === undefined ? paths : paths.map((path) => resolve(cwd, path)))];
}

/**
 * Cursor's `postToolUse` (https://cursor.com/docs/hooks, read on 2026-12-21): `tool_name` is
 * `Write` for a file edit, `cwd` the working directory; a failed tool fires `postToolUseFailure`
 * instead. The page shows no input of `Write`. Its companion on third-party hooks says scripts for
 * Claude Code's `Write` and `Edit` run on it unchanged, so the file is read from their key,
 * `file_path`; an edit without it is named on stderr. Context goes in `additional_context`.
 */
const cursor: EditCodec = {
  parse(stdin) {
    const input = hookObject(stdin);
    if (input.hook_event_name !== "postToolUse" || input.tool_name !== "Write") return [];
    const paths = stringAt(input.tool_input, "file_path");
    if (paths.length === 0) return "Cursor's Write event names no file_path; nothing run";
    return resolved(sessionCwd(input), paths);
  },
  render: (context) =>
    `${JSON.stringify(context === null ? {} : { additional_context: context })}\n`,
};

/**
 * What `apply_patch` answers when it changed nothing. The page does not say whether a failed patch
 * fires the hook; its answer, which the event carries as `tool_response`, does tell.
 */
const FAILED_PATCH = /^(?:apply_patch verification failed|Exit code: [1-9])/m;

/**
 * Codex's `PostToolUse` (https://learn.chatgpt.com/docs/hooks, read on 2026-12-21): `tool_name` is
 * `apply_patch` for a file edit, the patch is in `tool_input.command`, whose file headers are
 * relative to `cwd`, the session's working directory. Context goes in
 * `hookSpecificOutput.additionalContext`; no output says nothing.
 */
const codex: EditCodec = {
  parse(stdin) {
    const input = hookObject(stdin);
    const { tool_name: tool, tool_response: response } = input;
    if (tool !== "apply_patch") return [];
    if (typeof response === "string" && FAILED_PATCH.test(response)) return [];
    return resolved(sessionCwd(input), payloadPaths(objectOf(input.tool_input).command));
  },
  render: claude.render,
};

/** The post-edit codec of each harness. */
export const EDIT_CODECS: Readonly<Record<Harness, EditCodec>> = { claude, omp, cursor, codex };

export interface EditHookOptions {
  readonly harness: Harness;
  readonly stdin: string;
  /** Where the config resolves and the checks run. Default: the process's working directory. */
  readonly cwd?: string;
  /** Environment of git and the checks. Default: `process.env`. */
  readonly env?: NodeJS.ProcessEnv;
  /** The gate config, relative to `cwd`; not read with `local`. Default: `.aletha/gate.json`. */
  readonly config?: string;
  /**
   * `--local`: run the `edit` rows of the local folder's gate config over the work tree, and say
   * nothing outside a repository whose state root is its local folder (`localSides`).
   */
  readonly local?: boolean;
  /** Seconds the run may take. Default: `EDIT_BUDGET_SECONDS`. */
  readonly budgetSeconds?: number;
}

/** The context of a red run: the header, the capped report, and the rows the budget cut off. */
function contextOf(report: string, outOfBudget: readonly string[] | undefined): string {
  const unfinished =
    outOfBudget === undefined ? [] : [`not finished within the budget: ${outOfBudget.join(", ")}`];
  return [EDIT_HEADER, capReport(report), ...unfinished].join("\n");
}

/**
 * The context of the `edit` rows over `edited`, or null when there is nothing to say: no `edit`
 * row in the config (decided before anything runs) or a green run. `folder`: the local folder of a
 * `--local` run, whose `.aletha/gate.json` is read; no config path is passed then, so `runGate`
 * finds the local folder as the judge of the work tree itself. Throws a `GateRefusal` for a
 * missing or invalid config and a refused run.
 */
async function editContext(
  options: EditHookOptions,
  edited: readonly string[],
  runner: typeof runGate,
  folder: string | undefined,
): Promise<string | null> {
  const cwd = options.cwd ?? process.cwd();
  const config =
    folder === undefined ? (options.config ?? GATE_CONFIG_PATH) : join(folder, GATE_CONFIG_PATH);
  if (!readGateConfig(config, cwd).checks.some(hasEdit)) return null;
  const budgetSeconds = options.budgetSeconds ?? EDIT_BUDGET_SECONDS;
  const env = options.env === undefined ? {} : { env: options.env };
  const run = { cwd, edited, budgetSeconds, ...env };
  const { report, green, outOfBudget } = await runner(
    folder === undefined ? config : undefined,
    run,
  );
  return green ? null : contextOf(report, outOfBudget);
}

/**
 * The local folder of a `--local` run (`localSides`), or the cause of its silent answer (null:
 * none, not even on stderr); without `--local`, no folder.
 */
function editSide(
  options: EditHookOptions,
): { folder: string | undefined } | { silent: string | null } {
  if (options.local !== true) return { folder: undefined };
  const found = localSides(options.cwd ?? process.cwd(), options.env ?? process.env);
  if (found.kind === "local") return { folder: found.folder };
  return { silent: found.kind === "unknown" ? found.cause : null };
}

/**
 * Runs the `edit` rows of the gate config over the files the harness's post-edit event names and
 * returns the hook's stdout and stderr. Silent (the codec's empty answer) when the event names no
 * file, the config has no `edit` row, or the run is green. Unreadable stdin, a missing or invalid
 * config, a refused run and any other failure are silent too, with one line on stderr naming the
 * cause. Never rejects and never blocks: a hook that failed must not stop the harness. With
 * `--local` (`options.local`) it says nothing, not even on stderr, before reading stdin outside a
 * repository whose state root is its local folder (`localSides`); a local folder that cannot be
 * told is a cause on stderr.
 */
export async function editHook(
  options: EditHookOptions,
  runner: typeof runGate = runGate,
): Promise<{ stdout: string; stderr: string }> {
  const codec = EDIT_CODECS[options.harness];
  const silent = (cause: string | null) => ({
    stdout: codec.render(null),
    stderr: cause === null ? "" : `aletha hook edit: ${cause}\n`,
  });
  const side = editSide(options);
  if ("silent" in side) return silent(side.silent);
  const input = decodeHookInput(options.stdin);
  if (typeof input === "string") return silent(`stdin is ${input}; nothing run`);
  const edited = codec.parse(input);
  if (typeof edited === "string") return silent(edited);
  if (edited.length === 0) return silent(null);
  try {
    const context = await editContext(options, edited, runner, side.folder);
    return { stdout: codec.render(context), stderr: "" };
  } catch (error) {
    // The harness ran the edit already; whatever failed here is reported, never thrown at it.
    const cause = error instanceof GateRefusal ? error.message : String(error);
    // One line on stderr: a refusal that lists problems keeps its first, which names the file.
    return silent(cause.split("\n")[0] ?? cause);
  }
}
