import { DEFAULT_BUDGET_SECONDS } from "./gate-config.ts";

/** The harnesses `planStopHook` plans a stop-hook file for: those `aletha hook stop` speaks to. */
export const STOP_HOOK_HARNESSES = ["claude", "omp", "cursor", "codex"] as const;
export type StopHookHarness = (typeof STOP_HOOK_HARNESSES)[number];

export interface StopHookRequest {
  readonly harness: StopHookHarness;
  /** The command line that runs the CLI in the target repo, such as `npx aletha`: one line. */
  readonly cli: string;
  /** The hook file's present text, or null when the repo has none. */
  readonly existing: string | null;
}

export interface StopHookPlan {
  /** The harness's hook file, relative to the repo root. */
  readonly path: string;
  /** The file's complete new text; equal to `existing` when nothing has to change. */
  readonly content: string;
}

/** A hook file that cannot be planned; `issues` holds one `<path>: <problem>; <fix>` line each. */
export class InitHookError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(issues.join("\n"));
    this.name = "InitHookError";
    this.issues = issues;
  }
}

/**
 * What every harness here is given per hook, in seconds: the gate's default budget plus a minute
 * for git and the hook itself, so the harness does not cut a gate short that is still in budget.
 */
const TIMEOUT_SECONDS = DEFAULT_BUDGET_SECONDS + 60;

type JsonObject = Record<string, unknown>;

/**
 * Where a harness with a JSON hook file keeps its stop hooks: the list `hooks.<event>` of `path`.
 * `grouped`: the list holds matcher groups, each with its own `hooks` list of handlers; otherwise
 * it holds the handlers themselves. `versioned`: the file needs a top-level `version`.
 */
interface JsonLayout {
  readonly path: string;
  readonly event: string;
  readonly grouped: boolean;
  readonly versioned: boolean;
}

/**
 * Claude Code (https://code.claude.com/docs/en/hooks, "Hook locations", "Configuration", "Common
 * fields"): the project file `.claude/settings.json`; `hooks.Stop` is a list of matcher groups
 * (`Stop` takes no matcher), each with `hooks`: handlers `{"type":"command","command":…}` with an
 * optional `timeout` in seconds (default 600).
 */
const claude: JsonLayout = {
  path: ".claude/settings.json",
  event: "Stop",
  grouped: true,
  versioned: false,
};

/**
 * Cursor (https://cursor.com/docs/hooks, "Project hooks", "Per-Script Configuration Options"): the
 * project file `.cursor/hooks.json` with a required `version` (1); `hooks.stop` is a list of
 * handlers `{"command":…}` run from the project root, with an optional `timeout` in seconds. The
 * page's `loop_limit` (follow-ups per stop hook, default 5) is left at its default.
 */
const cursor: JsonLayout = {
  path: ".cursor/hooks.json",
  event: "stop",
  grouped: false,
  versioned: true,
};

/**
 * Codex (https://learn.chatgpt.com/docs/hooks, "Where Codex looks for hooks", "Config shape"): the
 * trusted project's `.codex/hooks.json`; `hooks.Stop` is a list of matcher groups, each with
 * `hooks`: handlers `{"type":"command","command":…}` with an optional `timeout` in seconds
 * (default 600), run with the session's working directory.
 */
const codex: JsonLayout = {
  path: ".codex/hooks.json",
  event: "Stop",
  grouped: true,
  versioned: false,
};

const JSON_LAYOUTS: Readonly<Record<Exclude<StopHookHarness, "omp">, JsonLayout>> = {
  claude,
  cursor,
  codex,
};

/** omp loads every module under `.omp/hooks/pre/`; this one is Aletha's own. */
const OMP_PATH = ".omp/hooks/pre/aletha.ts";

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A JSON value's kind as a refusal names it. */
function kind(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "an array";
  return typeof value === "object" ? "an object" : `a ${typeof value}`;
}

function refuse(path: string, problem: string): never {
  throw new InitHookError([`${path}: ${problem}`]);
}

/** `existing` as the JSON object a hook file is; anything else is refused, never replaced. */
function parseRoot(path: string, existing: string): JsonObject {
  let value: unknown;
  try {
    value = JSON.parse(existing);
  } catch (error) {
    const cause = error instanceof Error ? error.message : String(error);
    refuse(
      path,
      `is not valid JSON (${cause}); correct it by hand (plain JSON: no comments, no trailing commas, no byte-order mark) or delete it, then run again`,
    );
  }
  if (!isObject(value)) {
    refuse(
      path,
      `holds ${kind(value)}, not a JSON object; make it an object such as {} or delete it, then run again`,
    );
  }
  return value;
}

/** The list `hooks.<event>` of `root`, created where a level is absent; another type is refused. */
function stopList(layout: JsonLayout, root: JsonObject): unknown[] {
  if (!Object.hasOwn(root, "hooks")) root.hooks = {};
  const hooks = root.hooks;
  if (!isObject(hooks)) {
    refuse(
      layout.path,
      `"hooks" is ${kind(hooks)}, not an object; make it an object of hook lists by event, then run again`,
    );
  }
  if (!Object.hasOwn(hooks, layout.event)) hooks[layout.event] = [];
  const list = hooks[layout.event];
  if (!Array.isArray(list)) {
    refuse(
      layout.path,
      `"hooks.${layout.event}" is ${kind(list)}, not a list; make it a list of hooks, then run again`,
    );
  }
  return list as unknown[];
}

/** Every handler object in a stop list; an item of another shape is left alone and not read. */
function handlers(layout: JsonLayout, list: readonly unknown[]): JsonObject[] {
  const items = list.filter(isObject);
  if (!layout.grouped) return items;
  return items.flatMap((group) => (Array.isArray(group.hooks) ? group.hooks.filter(isObject) : []));
}

/** The item a stop list gets for `command`: a handler, in its own matcher group where grouped. */
function entry(layout: JsonLayout, command: string): JsonObject {
  if (!layout.grouped) return { command, timeout: TIMEOUT_SECONDS };
  return { hooks: [{ type: "command", command, timeout: TIMEOUT_SECONDS }] };
}

function serialize(root: JsonObject): string {
  return `${JSON.stringify(root, null, 2)}\n`;
}

/** A handler's timeout that gives the gate its time: the planned one, or a larger one set by hand. */
function longEnough(timeout: unknown): boolean {
  return typeof timeout === "number" && timeout >= TIMEOUT_SECONDS;
}

/**
 * Puts `command` into the stop list of `root`; false when the file needs no change. A handler whose
 * command ends with `suffix` is Aletha's from an earlier run: its command is set, its timeout too
 * unless it is already long enough, and nothing is added. Without one, the entry goes to the end of
 * the list, after the hooks the repo already has.
 */
function wire(layout: JsonLayout, root: JsonObject, command: string, suffix: string): boolean {
  const list = stopList(layout, root);
  const ours = handlers(layout, list).filter(
    (handler) => typeof handler.command === "string" && handler.command.endsWith(suffix),
  );
  const stale = ours.filter(
    (handler) => handler.command !== command || !longEnough(handler.timeout),
  );
  const versionMissing = layout.versioned && !Object.hasOwn(root, "version");
  if (ours.length > 0 && stale.length === 0 && !versionMissing) return false;
  if (ours.length === 0) list.push(entry(layout, command));
  for (const handler of stale) {
    handler.command = command;
    if (!longEnough(handler.timeout)) handler.timeout = TIMEOUT_SECONDS;
  }
  if (versionMissing) root.version = 1;
  return true;
}

function planJson(layout: JsonLayout, command: string, suffix: string, existing: string | null) {
  if (existing === null) {
    const hooks = { [layout.event]: [entry(layout, command)] };
    return serialize(layout.versioned ? { version: 1, hooks } : { hooks });
  }
  const root = parseRoot(layout.path, existing);
  return wire(layout, root, command, suffix) ? serialize(root) : existing;
}

/**
 * The package the omp module imports its types from. Put into the module's text by value: a line
 * of this file that reads as an import of it would be one in the CLI bundle too, where the promote
 * guard (`tools/promote.mjs`, `foreignImports`) takes it for a module the bundle loads.
 */
const OMP_API = "@oh-my-pi/pi-coding-agent";

/**
 * The omp extension module that runs `command` at `session_stop`: the stop part of this repo's
 * `.omp/hooks/pre/aletha.ts`, with the command line run through the shell instead of a launcher
 * under `tools/`. The handler is synchronous on purpose: omp abandons an async handler after its
 * 30 s handler budget.
 */
function ompModule(command: string): string {
  return `// Aletha stop gate for omp. Generated by \`aletha init\`: a rerun replaces this file.
import { spawnSync } from "node:child_process";
import type { ExtensionAPI } from ${JSON.stringify(OMP_API)};

// The stop gate's command line; the shell runs it in the session's working directory.
const STOP_COMMAND = ${JSON.stringify(command)};
// The gate's default budget plus a minute, so a gate still in budget is not cut short.
const TIMEOUT_MS = ${String(TIMEOUT_SECONDS * 1000)};

type StopVerdict = { block: false } | { block: true; reason: string };

/** The command's verdict ({"block":true,"reason":…} or {"block":false}), or null for none. */
function parseVerdict(stdout: string): StopVerdict | null {
  try {
    const value = JSON.parse(stdout) as { block?: unknown; reason?: unknown };
    if (value.block === false) return { block: false };
    if (value.block === true && typeof value.reason === "string") {
      return { block: true, reason: value.reason };
    }
  } catch {
    // Not JSON: no verdict.
  }
  return null;
}

export default function aletha(pi: ExtensionAPI): void {
  // Synchronous on purpose: omp abandons an async handler after 30 s, the gate may need longer.
  pi.on("session_stop", (event, ctx) => {
    const input = {
      stop_hook_active: event.stop_hook_active,
      session_id: ctx.sessionManager.getSessionId(),
    };
    const result = spawnSync(STOP_COMMAND, {
      shell: true,
      cwd: ctx.cwd,
      input: JSON.stringify(input),
      encoding: "utf8",
      timeout: TIMEOUT_MS,
    });
    const verdict = parseVerdict(result.stdout ?? "");
    if (verdict?.block === false) return undefined;
    if (verdict !== null) return { continue: true, additionalContext: verdict.reason };
    // No verdict: hold a fresh stop with the cause; a continued one may end.
    if (event.stop_hook_active === true) return undefined;
    const output = ((result.stdout ?? "") + (result.stderr ?? "")).trim();
    const cause =
      result.error?.message ?? "exit " + String(result.status) + "\\n" + (output || "(no output)");
    return {
      continue: true,
      additionalContext: "The Aletha stop gate (" + STOP_COMMAND + ") gave no verdict: " + cause,
    };
  });
}
`;
}

/**
 * Plans the file that makes `harness` call `<cli> hook stop --harness <harness>` when a session
 * ends: its repo-relative path and complete new text. Pure: the caller reads `existing` and writes
 * `content`.
 *
 * The JSON files (Claude Code, Cursor, Codex) are merged: every other key, hook group and hook
 * stays, in its order, and the Aletha entry goes after the stop hooks the file already has. A file
 * that already holds the entry comes back byte for byte; an entry from an earlier run with another
 * command line gets the new command, and the timeout unless a larger one was set by hand. A
 * changed file is written as two-space JSON, so its layout does not stay (and a number is written
 * as JavaScript prints it). Text that is no JSON object (comments included), or a
 * `hooks` or stop list of another type, throws an `InitHookError` that names the file and the fix.
 *
 * The omp module is Aletha's own file: `existing` is not read and the module is written whole.
 * `cli` is used without the blanks around it.
 */
export function planStopHook(request: StopHookRequest): StopHookPlan {
  const { harness, existing } = request;
  if (!STOP_HOOK_HARNESSES.includes(harness)) {
    throw new InitHookError([
      `harness: ${JSON.stringify(harness)} is not a harness a stop hook is planned for; pass one of ${STOP_HOOK_HARNESSES.join(", ")}`,
    ]);
  }
  const cli = request.cli.trim();
  const path = harness === "omp" ? OMP_PATH : JSON_LAYOUTS[harness].path;
  if (cli === "" || /[\r\n]/.test(cli)) {
    refuse(
      path,
      `the CLI command line ${JSON.stringify(request.cli)} is blank or has more than one line; pass the one line that runs the CLI in this repo, such as "npx aletha"`,
    );
  }
  const suffix = ` hook stop --harness ${harness}`;
  const command = `${cli}${suffix}`;
  if (harness === "omp") return { path, content: ompModule(command) };
  return { path, content: planJson(JSON_LAYOUTS[harness], command, suffix, existing) };
}

/** The hook file `planStopHook` writes for `harness`, relative to the repo root. */
export function stopHookPath(harness: StopHookHarness): string {
  return harness === "omp" ? OMP_PATH : JSON_LAYOUTS[harness].path;
}

/**
 * The handlers in the stop list of a JSON hook file's text; none when the text is no JSON object,
 * when `hooks` or the stop list is of another type, or when the file lacks the `version` its
 * harness requires (`planStopHook` would change such a file, so it is not the file it writes).
 */
function stopHandlers(layout: JsonLayout, text: string): JsonObject[] {
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    return [];
  }
  if (!isObject(root) || !isObject(root.hooks)) return [];
  if (layout.versioned && !Object.hasOwn(root, "version")) return [];
  const list = Object.hasOwn(root.hooks, layout.event) ? root.hooks[layout.event] : null;
  return Array.isArray(list) ? handlers(layout, list) : [];
}

/** The line `ompModule` writes the command line on; the string may hold any character but a line feed. */
const OMP_COMMAND_LINE = /^const STOP_COMMAND = (".*");$/s;

/**
 * The command line of an omp module, read from its first `STOP_COMMAND` line. Matched by line: no
 * TypeScript is parsed, so a line of this form inside a block comment counts too.
 */
function ompStopCommand(text: string): string | null {
  const literal = text
    .split(/\r?\n/)
    .map((line) => OMP_COMMAND_LINE.exec(line)?.[1])
    .find((found) => found !== undefined);
  if (literal === undefined) return null;
  try {
    const command: unknown = JSON.parse(literal);
    return typeof command === "string" ? command : null;
  } catch {
    return null;
  }
}

/**
 * Whether `text`, the content of `stopHookPath(harness)`, holds the stop command as `planStopHook`
 * writes it: for Claude Code, Cursor and Codex a handler in the file's stop list whose `command`
 * ends with ` hook stop --harness <harness>`; for omp a `STOP_COMMAND` line whose string ends so.
 * Whatever starts the command line (the CLI) is not judged, and neither is a handler's timeout.
 * Never throws: text of another form is not wired.
 */
export function stopHookWired(harness: StopHookHarness, text: string): boolean {
  const suffix = ` hook stop --harness ${harness}`;
  if (harness === "omp") return ompStopCommand(text)?.endsWith(suffix) === true;
  return stopHandlers(JSON_LAYOUTS[harness], text).some(
    (handler) => typeof handler.command === "string" && handler.command.endsWith(suffix),
  );
}
