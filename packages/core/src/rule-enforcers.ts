// Which enforcer names of a rule table are real in a repository (L-3, `rule-table.ts`): a row of
// the gate config, a job of a workflow, a wired hook, a file. Pure: the caller reads the files.

/** What the repository has that a rule can name. */
export interface EnforcerFacts {
  /** The row ids of `.aletha/gate.json`. */
  readonly gateIds: ReadonlySet<string>;
  /** The job ids of the workflow files. */
  readonly jobs: ReadonlySet<string>;
  /** The hooks a harness runs (`wiredHooks`). */
  readonly hooks: ReadonlySet<string>;
  /** Whether a repo-relative path is a file of the repository. */
  readonly isFile: (path: string) => boolean;
}

/** Whether `token` (`gate:<id>`, `ci:<job>`, `hook:<name>` or a path) names something real. */
export function enforcerExists(token: string, facts: EnforcerFacts): boolean {
  const [, kind, name = ""] = /^(gate|ci|hook):(.*)$/.exec(token) ?? [];
  if (kind === "gate") return facts.gateIds.has(name);
  if (kind === "ci") return facts.jobs.has(name);
  if (kind === "hook") return facts.hooks.has(name);
  return facts.isFile(token);
}

/** The job ids of a workflow file: the first level of keys below its top-level `jobs:`. */
export function workflowJobs(yaml: string): string[] {
  const lines = yaml.split(/\r?\n/);
  const start = lines.findIndex((line) => /^(["']?)jobs\1:\s*(?:#.*)?$/.test(line));
  if (start === -1) return [];
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^[^\s#]/.test(line));
  const keys = rest.slice(0, end === -1 ? rest.length : end).flatMap((line) => {
    const [, indent, , id] = /^( +)(["']?)([A-Za-z_][\w-]*)\2:(?:\s|$)/.exec(line) ?? [];
    return indent === undefined || id === undefined ? [] : [{ indent: indent.length, id }];
  });
  return keys.filter(({ indent }) => indent === keys[0]?.indent).map(({ id }) => id);
}

/** Aletha's own hook in a command line: `<cli> hook stop --harness claude`. */
const OWN_HOOK = / hook ([a-z]+) --harness /g;
/** A script a command line runs: its name without folder and extension. */
const SCRIPT = /([\w.-]+)\.(?:[cm]?[jt]s|sh|py|rb)(?=["'\s]|$)/g;

const namesIn = (command: string, pattern: RegExp): string[] =>
  [...command.matchAll(pattern)].flatMap((match) => match[1] ?? []);

/** Every string under a key `command` at any depth of `value`. */
function commandsIn(value: unknown): string[] {
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([key, inner]: [string, unknown]) =>
    key === "command" && typeof inner === "string" ? [inner] : commandsIn(inner),
  );
}

/**
 * The names of the hooks the harness file `text` wires: `stop` for a command that runs `aletha
 * hook stop`, and the name of each script a command runs. `json`: the `hooks` of Claude Code,
 * Codex or Cursor, none when the file is no JSON or switches its hooks off. Else omp's module,
 * read line by line without its comments.
 */
export function wiredHooks(text: string, json: boolean): string[] {
  if (!json) {
    const code = text.split("\n").filter((line) => !/^\s*(?:\/\/|\/?\*)/.test(line));
    return code.flatMap((line) => namesIn(line, OWN_HOOK));
  }
  let settings: unknown;
  try {
    settings = JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return [];
    throw error;
  }
  if (typeof settings !== "object" || settings === null) return [];
  const { hooks, disableAllHooks } = settings as Record<string, unknown>;
  if (disableAllHooks === true) return [];
  return commandsIn(hooks).flatMap((command) => [
    ...namesIn(command, OWN_HOOK),
    ...namesIn(command, SCRIPT),
  ]);
}
