// Whether a `hook:<name>` enforcer token of the AGENTS.md rule table is really wired: the script
// `tools/hooks/<name>.mjs` exists and every harness file this repo ships registers it. Pure: the
// caller passes file contents. A mention as text (a comment, another JSON key, an argument of
// another hook's command) does not count.

const CLAUDE_SETTINGS = ".claude/settings.json";
const OMP_HOOK = ".omp/hooks/pre/trellis.ts";
/** A shell word: double-quoted (backslash escapes), single-quoted, or bare. */
const SHELL_WORD = /"((?:[^"\\]|\\.)*)"|'([^']*)'|([^\s"']+)/g;
/**
 * A span of a command: double-quoted, single-quoted, bare (a backslash escapes the next
 * character), or a quote or backslash that opens nothing complete.
 */
const SPAN = /"((?:[^"\\]|\\[\s\S])*)"|'[^']*'|((?:[^"'\\]|\\[\s\S])+)|(["'\\])/g;
/** Outside quotes: a redirection, pipe, list or background operator, or a second line. */
const SHELL_OPERATOR = /[<>|;&\n]/;
/** Outside single quotes: command substitution or a parameter expansion that may abort. */
const SUBSTITUTION = /`|\$\(|\$\{/;
const PROJECT_DIR = /^(?:\$CLAUDE_PROJECT_DIR|\$\{CLAUDE_PROJECT_DIR\})\//;
const HOOK_SCRIPT = /(?:^|\/)(tools\/hooks\/[^/]+\.mjs)$/;
const QUOTES = ["'", '"', "`"];

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function shellWords(command) {
  return [...command.matchAll(SHELL_WORD)].map(
    ([, double, single, bare]) => double?.replace(/\\(.)/g, "$1") ?? single ?? bare,
  );
}

/**
 * Whether `command` is more than one simple command: an operator outside quotes, a command
 * substitution or `${…}` expansion outside single quotes (`${CLAUDE_PROJECT_DIR}` aside), or an
 * unclosed quote.
 */
function isCompound(command) {
  for (const [, double, bare, unclosed] of command.matchAll(SPAN)) {
    if (unclosed !== undefined) return true;
    const text = (double ?? bare ?? "").replaceAll("${CLAUDE_PROJECT_DIR}", "");
    if (SUBSTITUTION.test(text)) return true;
    if (bare !== undefined && SHELL_OPERATOR.test(bare)) return true;
  }
  return false;
}

/**
 * The repo-relative script a hook `command` runs with node: a simple command (no redirection,
 * pipe, list, background or substitution) whose first word is `node` (or a path ending in
 * `/node`) and whose second word is the script, no option before it (`node --check x.mjs` only
 * parses x.mjs), with a leading `$CLAUDE_PROJECT_DIR/` or `./` removed. Any other command: null.
 */
export function nodeScript(command) {
  if (isCompound(command)) return null;
  const [program, script] = shellWords(command);
  if (program === undefined || !/(?:^|\/)node$/.test(program)) return null;
  if (script === undefined || script.startsWith("-")) return null;
  return script.replace(PROJECT_DIR, "").replace(/^\.\//, "");
}

/** The `command` strings of the entries `hooks.<Event>[].hooks[]` with `"type": "command"`. */
function commandEntries(settings) {
  const events =
    isObject(settings) && isObject(settings.hooks) ? Object.values(settings.hooks) : [];
  return events
    .filter(Array.isArray)
    .flat()
    .flatMap((group) => (isObject(group) && Array.isArray(group.hooks) ? group.hooks : []))
    .filter((entry) => isObject(entry) && entry.type === "command")
    .map((entry) => entry.command)
    .filter((command) => typeof command === "string");
}

/**
 * The scripts that the hook entries of a Claude Code `.claude/settings.json` run with node:
 * `{ scripts, error }`. `error` (with its fix) is set when the text is no JSON or the settings
 * switch every hook off (`"disableAllHooks": true`).
 */
export function claudeHookScripts(text) {
  let settings;
  try {
    settings = JSON.parse(text);
  } catch (error) {
    return { scripts: [], error: `is not valid JSON (${error.message}); fix: repair the file` };
  }
  if (isObject(settings) && settings.disableAllHooks === true) {
    return {
      scripts: [],
      error: 'sets "disableAllHooks": true, so no hook runs; fix: remove the key',
    };
  }
  const scripts = commandEntries(settings).map(nodeScript);
  return { scripts: scripts.filter((script) => script !== null), error: null };
}

/** End index of the `//` or `/* … *\/` comment that starts at `i`, or -1 when none starts there. */
function commentEnd(source, i) {
  if (source[i] !== "/") return -1;
  const close = { "/": "\n", "*": "*/" }[source[i + 1]];
  if (close === undefined) return -1;
  const end = source.indexOf(close, i + 2);
  return end === -1 ? source.length : end + close.length;
}

/** The value of the string literal that opens at `start` and the index after it. */
function readString(source, start) {
  const quote = source[start];
  let value = "";
  let i = start + 1;
  while (i < source.length && source[i] !== quote) {
    if (source[i] === "\\") {
      value += source[i + 1] ?? "";
      i += 2;
    } else {
      value += source[i];
      i += 1;
    }
  }
  return { value, end: i + 1 };
}

/**
 * The values of the string and template literals of a JavaScript or TypeScript `source` outside
 * comments. A small lexer, not a parser: a template literal's `${…}` stays in its value, and a
 * regular expression literal is read as code, so a quote or `//` inside one can mislead it.
 */
export function codeStrings(source) {
  const strings = [];
  let i = 0;
  while (i < source.length) {
    const end = commentEnd(source, i);
    if (end !== -1) {
      i = end;
    } else if (QUOTES.includes(source[i])) {
      const literal = readString(source, i);
      strings.push(literal.value);
      i = literal.end;
    } else {
      i += 1;
    }
  }
  return strings;
}

/**
 * The `tools/hooks/<name>.mjs` scripts the omp extension `.omp/hooks/pre/trellis.ts` names in a
 * string literal outside comments (an import specifier or a path it spawns). It cannot see
 * whether a `pi.on(…)` handler reaches that literal.
 */
export function ompHookScripts(source) {
  return codeStrings(source).flatMap((value) => {
    const match = HOOK_SCRIPT.exec(value);
    return match === null ? [] : [match[1]];
  });
}

/** The harness files this repo ships, how each registers a hook script, and the fix to name. */
const HARNESSES = [
  {
    file: CLAUDE_SETTINGS,
    read: claudeHookScripts,
    missing: (script) => `has no hook entry whose command runs ${script}`,
    fix: (script) =>
      `add {"type": "command", "command": "node \\"$CLAUDE_PROJECT_DIR/${script}\\" …"} with the arguments the script's usage names to a "hooks" event's "hooks" list, or drop the token`,
  },
  {
    file: OMP_HOOK,
    read: (source) => ({ scripts: ompHookScripts(source), error: null }),
    missing: (script) => `names ${script} in no string literal outside comments`,
    fix: (script) =>
      `import it or spawn "../../../${script}" from a pi.on(…) handler there, or drop the token`,
  },
];

/** The harness files whose contents `hookErrors` needs. */
export const HARNESS_FILES = HARNESSES.map((harness) => harness.file);

function harnessProblem(harness, content, script) {
  if (content === null) return `${harness.file} is missing; fix: ${harness.fix(script)}`;
  const { scripts, error } = harness.read(content);
  if (error !== null) return `${harness.file} ${error}`;
  if (scripts.includes(script)) return null;
  return `${harness.file} ${harness.missing(script)}; fix: ${harness.fix(script)}`;
}

/**
 * Why the token `hook:<name>` names no wired hook, one message per problem; none when it is
 * wired. `hooks.files`: names of the existing `tools/hooks/<name>.mjs`; `hooks.contents`: each
 * of `HARNESS_FILES` → its content, or null when the file is missing.
 */
export function hookErrors(name, hooks) {
  const script = `tools/hooks/${name}.mjs`;
  const problems = hooks.files.includes(name)
    ? []
    : [`${script} does not exist; fix: add the script or drop the token`];
  for (const harness of HARNESSES) {
    const problem = harnessProblem(harness, hooks.contents[harness.file] ?? null, script);
    if (problem !== null) problems.push(problem);
  }
  return problems.map((problem) => `hook:${name}: ${problem}`);
}
