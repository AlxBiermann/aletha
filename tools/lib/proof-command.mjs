// The rule for proof commands (#226): a proof never runs the test suite on this checkout. The exec
// gate runs it once per tree (`gate-exec` in CI, the pre-push hook's gate in `ship`); a proof that
// runs it again doubles the slowest step (docs/architecture.md, "`gate-exec` time").
// `tools/evidence.mjs run` refuses such a command before it executes; `rerun` does not apply it.
//
// The command is split into simple commands at unquoted `;`, `&&`, `||`, `|`, `&`, newlines and
// parentheses, with quotes and backslashes resolved; no further shell parsing. A command inside
// `bash -c '…'`, `$(…)`, a script file or a `with-copy.mjs` argument is one word and not inspected:
// `with-copy.mjs` runs it on another tree, often expecting red.

/** The gate check that runs the test suite, and the only check of its phase. */
export const TEST_CHECK = { id: "test", phase: "exec" };

export const STATIC_GATE = "pnpm gate --phase static";

const BY_PATH = `specific tests by path: \`pnpm exec vitest run --config vitest.config.ts <path> -t "<name>"\` with \`--expect-output 'Tests +[1-9][0-9]* passed'\``;

const TOKEN = new RegExp(
  [
    String.raw`(?<space>[^\S\n]+)`,
    String.raw`(?<continuation>\\\n)`,
    String.raw`(?<escaped>\\[^])`,
    String.raw`(?<single>'[^']*')`,
    String.raw`(?<double>"(?:\\[^]|[^"\\])*")`,
    String.raw`(?<comment>(?<![^\s;|&()])#[^\n]*)`,
    String.raw`(?<operator>(?<![<>])&(?!>)|[;|()\n])`,
    String.raw`(?<plain>[^\s'"\\;|&()#]+|[^])`,
  ].join("|"),
  "g",
);

/** The literal text a quoted or escaped piece of a word stands for. */
const PIECE = {
  escaped: (text) => text.slice(1),
  single: (text) => text.slice(1, -1),
  double: (text) => text.slice(1, -1).replace(/\\([$`"\\])/g, "$1"),
  plain: (text) => text,
};

/** The simple commands of `command`, each as its words with quotes resolved. Pure. */
export function simpleCommands(command) {
  const commands = [];
  let words = [];
  let word = null;
  const endWord = () => {
    if (word !== null) words.push(word);
    word = null;
  };
  for (const match of command.matchAll(TOKEN)) {
    const [kind, text] = Object.entries(match.groups).find(([, value]) => value !== undefined);
    if (kind === "space" || kind === "operator") endWord();
    if (kind === "operator" && words.length > 0) {
      commands.push(words);
      words = [];
    }
    if (Object.hasOwn(PIECE, kind)) word = (word ?? "") + PIECE[kind](text);
  }
  endWord();
  if (words.length > 0) commands.push(words);
  return commands;
}

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const PREFIXES = new Set(["!", "{", "}", "time", "exec", "command", "env"]);
const KEYWORDS = new Set(["if", "then", "elif", "else", "do", "while", "until"]);

/** The words from the command name on: leading assignments, `env`, `exec` and keywords dropped. */
function commandWords(words) {
  const start = words.findIndex((w) => !ASSIGNMENT.test(w) && !PREFIXES.has(w) && !KEYWORDS.has(w));
  return start === -1 ? [] : words.slice(start);
}

/** `--name=value` as `["--name", "value"]`; any other word as `[word, undefined]`. */
function splitFlag(word) {
  const eq = word.indexOf("=");
  return word.startsWith("-") && eq > 0 ? [word.slice(0, eq), word.slice(eq + 1)] : [word];
}

const GATE_SCRIPT = /^(\.\/)?tools\/gate\/run\.mjs$/;

/** The arguments of an invocation of this checkout's Stage 0 gate, or null for anything else. */
function gateArgs([name, ...rest]) {
  if (name === "node") return GATE_SCRIPT.test(rest[0] ?? "") ? rest.slice(1) : null;
  if (name !== "pnpm") return null;
  const args = rest[0] === "run" ? rest.slice(1) : rest;
  return args[0] === "gate" ? args.slice(1) : null;
}

const GATE_FLAGS = {
  "--only": (selection, value) => ({
    ...selection,
    only: (value ?? "")
      .split(",")
      .map((id) => id.trim())
      .filter((id) => id !== ""),
  }),
  "--phase": (selection, value) => ({ ...selection, phase: value ?? "" }),
  "--root": (selection) => ({ ...selection, root: true }),
};

/** The gate's selection as `tools/gate/run.mjs` parses it: the last `--only`/`--phase` wins. */
export function gateSelection(args) {
  let selection = { only: null, phase: null, root: false };
  for (let i = 0; i < args.length; i++) {
    const [flag, inline] = splitFlag(args[i]);
    if (!Object.hasOwn(GATE_FLAGS, flag)) continue;
    const value = inline ?? args[++i];
    selection = GATE_FLAGS[flag](selection, value);
  }
  return selection;
}

/** The replacement for a gate whose selection includes `test`. */
function gateReplacement({ only, phase }) {
  if (phase === TEST_CHECK.phase) return [BY_PATH];
  if (only === null) return [`\`${STATIC_GATE}\` (every static check)`, `or ${BY_PATH}`];
  const rest = only.filter((id) => id !== TEST_CHECK.id);
  if (rest.length === 0) return [BY_PATH];
  return [`\`pnpm gate --only ${rest.join(",")}\` (the same list without test)`, `or ${BY_PATH}`];
}

/** The replacement when `words` run this checkout's gate with `test` selected, else null. */
function gateFinding(words) {
  const args = gateArgs(words);
  if (args === null) return null;
  const selection = gateSelection(args);
  if (selection.root) return null;
  const phaseRunsTest = selection.phase === null || selection.phase === TEST_CHECK.phase;
  const onlyRunsTest = selection.only === null || selection.only.includes(TEST_CHECK.id);
  return phaseRunsTest && onlyRunsTest ? gateReplacement(selection) : null;
}

const VITEST_BIN = /(^|\/)vitest$/;
const VITEST_RUNS = new Set(["run", "watch", "dev"]);
const VITEST_VALUE_FLAGS = new Set([
  "--config",
  "-c",
  "-t",
  "--testNamePattern",
  "--reporter",
  "--project",
]);
const VITEST_SCOPE_FLAGS = new Set(["--dir", "--root", "-r"]);

/** The arguments of a vitest invocation (`vitest`, `pnpm [exec] vitest`, `npx vitest`), or null. */
function vitestArgs(words) {
  const runner = words[0] === "pnpm" || words[0] === "npx";
  const at = runner ? (["exec", "dlx"].includes(words[1]) ? 2 : 1) : 0;
  return VITEST_BIN.test(words[at] ?? "") ? words.slice(at + 1) : null;
}

/** Whether vitest's `args` run every test file: a test-running command and no file filter. */
export function vitestRunsSuite(args) {
  const [first, ...rest] = args;
  const subcommand = first !== undefined && !first.startsWith("-");
  if (subcommand && !VITEST_RUNS.has(first)) return false;
  const flags = subcommand ? rest : args;
  for (let i = 0; i < flags.length; i++) {
    const [flag, inline] = splitFlag(flags[i]);
    if (VITEST_SCOPE_FLAGS.has(flag) || !flag.startsWith("-")) return false;
    if (VITEST_VALUE_FLAGS.has(flag) && inline === undefined) i++;
  }
  return true;
}

/** The replacement when `words` run the whole vitest suite, else null. */
function vitestFinding(words) {
  const args = vitestArgs(words);
  return args !== null && vitestRunsSuite(args) ? [BY_PATH] : null;
}

/**
 * Why `command`, captured as a proof expecting exit `expectExit`, is refused, or null when it is
 * not: it runs this checkout's gate with the `test` check selected (no `--phase` and no `--only`,
 * `--phase exec`, or an `--only` list with `test`; `--root` is another tree), or vitest without a
 * file filter. A proof expecting a non-zero exit is a rejecting case and never refused. Pure.
 */
export function proofRefusal(command, expectExit = 0) {
  if (expectExit !== 0) return null;
  for (const words of simpleCommands(command).map(commandWords)) {
    const replacement = gateFinding(words) ?? vitestFinding(words);
    if (replacement === null) continue;
    const named = `\`${words.join(" ")}\``;
    return [
      `${named} runs the test suite on this checkout, and the exec gate already runs it once (\`gate-exec\` in CI, the pre-push hook in \`ship\`): no proof runs it again.`,
      `capture instead: ${replacement[0]}`,
      ...replacement.slice(1).map((line) => `  ${line}`),
      `A frozen criterion that names ${named} is captured with the replacement: no criteria change (\`coverage\` compares proof ids and the frozen criteria text, not commands); say so in summary.md under "Risks and deviations".`,
    ].join("\n");
  }
  return null;
}
