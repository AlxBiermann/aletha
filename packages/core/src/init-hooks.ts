import { DEFAULT_BUDGET_SECONDS } from "./gate-config.ts";
import { ompModule } from "./init-hooks-omp.ts";
import type { OmpTimeouts } from "./init-hooks-omp.ts";

/**
 * The harnesses `planStopHook` and `planEditHook` plan hooks for: those `aletha hook stop` and
 * `aletha hook edit` speak to.
 */
export const STOP_HOOK_HARNESSES = ["claude", "omp", "cursor", "codex"] as const;
export type StopHookHarness = (typeof STOP_HOOK_HARNESSES)[number];

export interface StopHookRequest {
  readonly harness: StopHookHarness;
  /** The command line that runs the CLI in the target repo, such as `npx aletha`: one line. */
  readonly cli: string;
  /** The hook file's present text, or null when the repo has none. */
  readonly existing: string | null;
  /**
   * omp only: whether the module holds the edit hook's `tool_result` handler too; default true.
   * False for a repo whose gate has no row with an `edit` command, where the handler would start
   * the CLI on every edit to run nothing.
   */
  readonly withEdit?: boolean;
}

export interface StopHookPlan {
  /** The harness's hook file, relative to the repo root. */
  readonly path: string;
  /** The file's complete new text; equal to `existing` when nothing has to change. */
  readonly content: string;
}

export interface EditHookRequest {
  readonly harness: StopHookHarness;
  /** The command line that runs the CLI in the target repo, such as `npx aletha`: one line. */
  readonly cli: string;
  /** The hook file's present text, or null when the repo has none. */
  readonly existing: string | null;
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
/** What a harness gives the edit hook, in seconds: above `aletha hook edit`'s own budget of 20 s. */
const EDIT_TIMEOUT_SECONDS = 30;
/** What a harness gives the start hook, in seconds: three git calls and the files status lists. */
const START_TIMEOUT_SECONDS = 30;
/** The limits the omp module gives its runs: the same as the other harnesses'. */
const OMP_TIMEOUTS: OmpTimeouts = {
  stop: TIMEOUT_SECONDS,
  edit: EDIT_TIMEOUT_SECONDS,
  start: START_TIMEOUT_SECONDS,
};
/** The end of the start hook's command line in Claude Code's file. */
const START_SUFFIX = " hook start --harness claude";

type JsonObject = Record<string, unknown>;

/**
 * Where a harness with a JSON hook file keeps a hook: the list `hooks.<event>` of `path`.
 * `grouped`: the list holds matcher groups, each with its own `hooks` list of handlers; otherwise
 * it holds the handlers themselves. `versioned`: the file needs a top-level `version`. `timeout`:
 * the planned handler's, in seconds.
 */
interface JsonLayout {
  readonly path: string;
  readonly event: string;
  readonly grouped: boolean;
  readonly versioned: boolean;
  readonly timeout: number;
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
  timeout: TIMEOUT_SECONDS,
};

/**
 * Claude Code's session-start hooks (https://code.claude.com/docs/en/hooks, "SessionStart", read
 * on 2026-12-08): the same file; `hooks.SessionStart` is a list of matcher groups, and a group
 * without a matcher runs for every source (`startup`, `resume`, `clear`, `compact`, `fork`). The
 * page says Claude Code adds a `SessionStart` hook's stdout to the session's context: `aletha hook
 * start` prints nothing there.
 */
const claudeStart: JsonLayout = {
  path: ".claude/settings.json",
  event: "SessionStart",
  grouped: true,
  versioned: false,
  timeout: START_TIMEOUT_SECONDS,
};

/** Where a harness keeps its post-edit hook, and the `matcher` of the tools that write files. */
interface EditLayout extends JsonLayout {
  readonly matcher: string;
}

/**
 * Claude Code's post-tool hooks (https://code.claude.com/docs/en/hooks, "PostToolUse"): the same
 * file; `hooks.PostToolUse` is a list of matcher groups, each with a `matcher` of tool names and
 * its `hooks`.
 */
const claudeEdit: EditLayout = {
  path: ".claude/settings.json",
  event: "PostToolUse",
  grouped: true,
  versioned: false,
  timeout: EDIT_TIMEOUT_SECONDS,
  matcher: "Write|Edit|MultiEdit|NotebookEdit",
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
  timeout: TIMEOUT_SECONDS,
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
  timeout: TIMEOUT_SECONDS,
};

const JSON_LAYOUTS: Readonly<Record<Exclude<StopHookHarness, "omp">, JsonLayout>> = {
  claude,
  cursor,
  codex,
};

/**
 * Cursor's post-tool hooks (https://cursor.com/docs/hooks, "postToolUse" and "Matcher
 * Configuration", read on 2026-12-21): the same file; a handler's `matcher` is tested against the
 * tool type, `Write` for a file edit. `afterFileEdit` names the file too, but has no output, so it
 * could not tell the agent anything.
 */
const cursorEdit: EditLayout = {
  ...cursor,
  event: "postToolUse",
  timeout: EDIT_TIMEOUT_SECONDS,
  matcher: "Write",
};

/**
 * Codex's post-tool hooks (https://learn.chatgpt.com/docs/hooks, "PostToolUse" and "Tool
 * coverage", read on 2026-12-21): the same file; file edits go through the tool `apply_patch`.
 */
const codexEdit: EditLayout = {
  ...codex,
  event: "PostToolUse",
  timeout: EDIT_TIMEOUT_SECONDS,
  matcher: "^apply_patch$",
};

const EDIT_LAYOUTS: Readonly<Record<Exclude<StopHookHarness, "omp">, EditLayout>> = {
  claude: claudeEdit,
  cursor: cursorEdit,
  codex: codexEdit,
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
    if (!(error instanceof SyntaxError)) throw error;
    refuse(
      path,
      `is not valid JSON (${error.message}); correct it by hand (plain JSON: no comments, no trailing commas, no byte-order mark) or delete it, then run again`,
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
function hookList(layout: JsonLayout, root: JsonObject): unknown[] {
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

/** The item a hook list gets for `command`: a handler, in its own matcher group where grouped. */
function entry(layout: JsonLayout, command: string): JsonObject {
  const { timeout } = layout;
  if (!layout.grouped) return { command, timeout };
  return { hooks: [{ type: "command", command, timeout }] };
}

function serialize(root: JsonObject): string {
  return `${JSON.stringify(root, null, 2)}\n`;
}

/** A handler's timeout that gives the hook its time: the planned one, or a larger one set by hand. */
function longEnough(layout: JsonLayout, timeout: unknown): boolean {
  return typeof timeout === "number" && timeout >= layout.timeout;
}

/**
 * Puts `command` into the hook list of `root`; false when the file needs no change. A handler whose
 * command ends with `suffix` is Aletha's from an earlier run: its command is set, its timeout too
 * unless it is already long enough, and nothing is added. Without one, the entry goes to the end of
 * the list, after the hooks the repo already has.
 */
function wire(layout: JsonLayout, root: JsonObject, command: string, suffix: string): boolean {
  const list = hookList(layout, root);
  const ours = handlers(layout, list).filter(
    (handler) => typeof handler.command === "string" && handler.command.endsWith(suffix),
  );
  const stale = ours.filter(
    (handler) => handler.command !== command || !longEnough(layout, handler.timeout),
  );
  const versionMissing = layout.versioned && !Object.hasOwn(root, "version");
  if (ours.length > 0 && stale.length === 0 && !versionMissing) return false;
  if (ours.length === 0) list.push(entry(layout, command));
  for (const handler of stale) {
    handler.command = command;
    if (!longEnough(layout, handler.timeout)) handler.timeout = layout.timeout;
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

/** `request.cli` without the blanks around it; a blank or multi-line one is refused for `path`. */
function oneLineCli(path: string, request: { readonly cli: string }): string {
  const cli = request.cli.trim();
  if (cli === "" || /[\r\n]/.test(cli)) {
    refuse(
      path,
      `the CLI command line ${JSON.stringify(request.cli)} is blank or has more than one line; pass the one line that runs the CLI in this repo, such as "npx aletha"`,
    );
  }
  return cli;
}

/**
 * Plans the file that makes `harness` call `<cli> hook stop --harness <harness>` when a session
 * ends, and for Claude Code and omp `<cli> hook start --harness <harness>` when one starts: its
 * repo-relative path and complete new text. Pure: the caller reads `existing` and writes `content`.
 *
 * The JSON files (Claude Code, Cursor, Codex) are merged: every other key, hook group and hook
 * stays, in its order, and the Aletha entry goes after the stop hooks the file already has. A file
 * that already holds the entry comes back byte for byte; an entry from an earlier run with another
 * command line gets the new command, and the timeout unless a larger one was set by hand. A
 * changed file is written as two-space JSON, so its layout does not stay (and a number is written
 * as JavaScript prints it). Text that is no JSON object (comments included), or a
 * `hooks` or stop list of another type, throws an `InitHookError` that names the file and the fix.
 * Claude Code's file gets a `SessionStart` group without a matcher (timeout 30 s) by the same
 * rules, after the stop entry; Cursor and Codex get no start hook.
 *
 * The omp module is Aletha's own file: `existing` is not read and the module is written whole,
 * with the start handlers, and the edit hook's `tool_result` handler too unless `withEdit` is
 * false (`planEditHook` plans the module with it). `cli` is used without the blanks around it.
 */
export function planStopHook(request: StopHookRequest): StopHookPlan {
  const { harness, existing } = request;
  if (!STOP_HOOK_HARNESSES.includes(harness)) {
    throw new InitHookError([
      `harness: ${JSON.stringify(harness)} is not a harness a stop hook is planned for; pass one of ${STOP_HOOK_HARNESSES.join(", ")}`,
    ]);
  }
  const path = harness === "omp" ? OMP_PATH : JSON_LAYOUTS[harness].path;
  const cli = oneLineCli(path, request);
  if (harness === "omp") {
    return { path, content: ompModule(cli, request.withEdit ?? true, OMP_TIMEOUTS) };
  }
  const suffix = ` hook stop --harness ${harness}`;
  const content = planJson(JSON_LAYOUTS[harness], `${cli}${suffix}`, suffix, existing);
  if (harness !== "claude") return { path, content };
  return { path, content: planJson(claudeStart, `${cli}${START_SUFFIX}`, START_SUFFIX, content) };
}

/** `entry` with the layout's matcher: on the matcher group, or for Cursor on the handler itself. */
function editEntry(layout: EditLayout, command: string): JsonObject {
  const { matcher } = layout;
  const plain = entry(layout, command);
  return layout.grouped ? { matcher, ...plain } : { ...plain, matcher };
}

/**
 * Merges the post-edit entry that runs `command` into `existing`: one matcher group (Cursor: one
 * handler with a matcher) for the file-writing tools, after the entries the file has. A handler
 * there whose command ends with `suffix` already runs `hook edit`: no entry is added, and as for
 * the stop hook its command is set to `command` when the CLI line differs; its matcher, timeout
 * and other keys stay. With every such handler on `command` the file comes back unchanged.
 */
function planEditJson(
  layout: EditLayout,
  command: string,
  suffix: string,
  existing: string | null,
): string {
  const added = editEntry(layout, command);
  if (existing === null) {
    const hooks = { [layout.event]: [added] };
    return serialize(layout.versioned ? { version: 1, hooks } : { hooks });
  }
  const root = parseRoot(layout.path, existing);
  const list = hookList(layout, root);
  const ours = handlers(layout, list).filter(
    (handler) => typeof handler.command === "string" && handler.command.endsWith(suffix),
  );
  const stale = ours.filter((handler) => handler.command !== command);
  const versionMissing = layout.versioned && !Object.hasOwn(root, "version");
  if (ours.length > 0 && stale.length === 0 && !versionMissing) return existing;
  if (ours.length === 0) list.push(added);
  for (const handler of stale) handler.command = command;
  if (versionMissing) root.version = 1;
  return serialize(root);
}

/**
 * Plans the file that makes `harness` call `<cli> hook edit --harness <harness>` after a tool
 * edited files: its repo-relative path and complete new text. Pure, and a sibling of
 * `planStopHook` with its merge rules and refusals; `planStopHook`'s output is a valid `existing`.
 *
 * Claude Code: `.claude/settings.json` gets a `PostToolUse` group (matcher
 * `Write|Edit|MultiEdit|NotebookEdit`, timeout 30 s); every other key and hook stays. A handler
 * that already runs `hook edit --harness claude` keeps its place, matcher and timeout and gets the
 * current command line; with that one already, the file comes back byte for byte. Codex:
 * `.codex/hooks.json` gets such a group with the matcher `^apply_patch$`; Cursor: `.cursor/hooks.json`
 * a `postToolUse` handler with the matcher `Write`. omp: the module `planStopHook` writes, which
 * holds both handlers; `existing` is not read.
 */
export function planEditHook(request: EditHookRequest): StopHookPlan {
  const { harness, existing } = request;
  if (!STOP_HOOK_HARNESSES.includes(harness)) {
    throw new InitHookError([
      `harness: ${JSON.stringify(harness)} is not a harness an edit hook is planned for; pass one of ${STOP_HOOK_HARNESSES.join(", ")}`,
    ]);
  }
  const path = stopHookPath(harness);
  const cli = oneLineCli(path, request);
  if (harness === "omp") return { path, content: ompModule(cli, true, OMP_TIMEOUTS) };
  const suffix = ` hook edit --harness ${harness}`;
  const layout = EDIT_LAYOUTS[harness];
  return { path, content: planEditJson(layout, `${cli}${suffix}`, suffix, existing) };
}

/** What a user-level hook's command line ends with: it gates only a repository with a local folder. */
const LOCAL_FLAG = " --local";

/**
 * Cursor runs a user-level hook from `~/.cursor/`, not from the project
 * (https://docs.grok.com/build/agents-window/hooks, "Configuration": the working directory by hook
 * source, read on 2026-12-09), and gives every hook the workspace root as `CURSOR_PROJECT_DIR`
 * ("Environment variables"): both commands change there first.
 */
const CURSOR_USER_PREFIX = 'cd "$CURSOR_PROJECT_DIR" && ';

export interface UserHookRequest {
  readonly harness: StopHookHarness;
  /** The command line that runs the CLI, such as `aletha`: one line. */
  readonly cli: string;
  /** The user-level file's path as a refusal names it, such as `/home/me/.claude/settings.json`. */
  readonly path: string;
  /** The file's present text, or null when there is none. */
  readonly existing: string | null;
}

/** The stop and the edit command of a user-level hooks file. */
function userCommands(harness: StopHookHarness, cli: string) {
  const line = harness === "cursor" ? `${CURSOR_USER_PREFIX}${cli.trim()}` : cli.trim();
  return {
    stop: `${line} hook stop --harness ${harness}${LOCAL_FLAG}`,
    edit: `${line} hook edit --harness ${harness}${LOCAL_FLAG}`,
  };
}

/**
 * The command lines the user-level hooks of `harness` run for the CLI line `cli`: the stop hook
 * `<cli> hook stop --harness <harness> --local`, then the edit hook
 * `<cli> hook edit --harness <harness> --local`, for Cursor each behind a change into the workspace
 * root. `cli` is used without the blanks around it.
 */
export function userHookCommands(harness: StopHookHarness, cli: string): string[] {
  const { stop, edit } = userCommands(harness, cli);
  return [stop, edit];
}

/**
 * Plans the text of the user-level hooks file of `harness` (`aletha init --local`): pure, with the
 * merge rules and refusals of `planStopHook` and `planEditHook`, `request.path` naming the file in
 * every refusal. The entries are `userHookCommands`: each JSON file gets the stop and the
 * post-edit entry, with the project files' matchers and timeouts; no
 * start entry, since `aletha hook start` records into the work tree. An entry of an earlier run is
 * recognised by its ending, ` --local` included, so an entry without `--local` (a project-level
 * one copied there by hand) is never rewritten. omp's file is the module of `planStopHook` with
 * both commands ending with `--local` and without start handlers; `existing` is not read.
 */
export function planUserHook(request: UserHookRequest): string {
  const { harness, path, existing } = request;
  if (!STOP_HOOK_HARNESSES.includes(harness)) {
    throw new InitHookError([
      `harness: ${JSON.stringify(harness)} is not a harness a stop hook is planned for; pass one of ${STOP_HOOK_HARNESSES.join(", ")}`,
    ]);
  }
  const cli = oneLineCli(path, request);
  if (harness === "omp") return ompModule(cli, true, OMP_TIMEOUTS, true);
  const { stop, edit } = userCommands(harness, cli);
  const stopSuffix = ` hook stop --harness ${harness}${LOCAL_FLAG}`;
  const content = planJson({ ...JSON_LAYOUTS[harness], path }, stop, stopSuffix, existing);
  const editSuffix = ` hook edit --harness ${harness}${LOCAL_FLAG}`;
  return planEditJson({ ...EDIT_LAYOUTS[harness], path }, edit, editSuffix, content);
}

/** The hook file `planStopHook` writes for `harness`, relative to the repo root. */
export function stopHookPath(harness: StopHookHarness): string {
  return harness === "omp" ? OMP_PATH : JSON_LAYOUTS[harness].path;
}

/** A wiring probe treats malformed JSON as unwired; planning instead refuses it in `parseRoot`. */
function probeJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

/**
 * The handlers in the stop list of a JSON hook file's text; none when the text is no JSON object,
 * when `hooks` or the stop list is of another type, or when the file lacks the `version` its
 * harness requires (`planStopHook` would change such a file, so it is not the file it writes).
 */
function stopHandlers(layout: JsonLayout, text: string): JsonObject[] {
  const root = probeJson(text);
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
  const command = probeJson(literal);
  return typeof command === "string" ? command : null;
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
