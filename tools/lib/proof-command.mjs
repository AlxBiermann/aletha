// The rule for proof commands (#226): a proof never runs the test suite on this checkout. The exec
// gate runs it once per tree (`gate-exec` in CI, the pre-push hook's gate in `ship`); a proof that
// runs it again doubles the slowest step (docs/architecture/gate-exec-time.md). Since #386 every
// way into this checkout's gate counts: `pnpm gate`, the launcher and the product CLI's `gate run`
// (`gateArgs`); since #393 also the `test` row's script, `tools/gate/checks/test.mjs`. Stage 0's
// runner, which had no `test` check after #393, is gone since #404.
// `tools/evidence.mjs run` refuses such a command before it executes. Since #229 the rule also
// holds for a stored bundle (`storedRunRefusals`): the gate row `proof-rules` refuses its runs as
// data, and `rerun` (also `rerun --check` in `gate-exec`) refuses before executing any of them. Both
// read only the bundle of the branch's own ticket, so records of earlier tickets are never judged.
//
// The command is split into simple commands at unquoted `;`, `&&`, `||`, `|`, `&`, newlines and
// parentheses, with quotes and backslashes resolved and redirections (`2>&1`, `> out.txt`) dropped;
// no further shell parsing. A command inside `bash -c '…'`, a double-quoted `"$(…)"`, backticks,
// a script file or a `with-copy.mjs` argument is one word and not inspected (`with-copy.mjs` runs
// it on another tree, often expecting red); the lines of a heredoc body are read as commands.
import { posix } from "node:path";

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
    String.raw`(?<comment>(?<![^\s;|&()<>])#[^\n]*)`,
    String.raw`(?<redirect>&>>?|[<>]+&?)`,
    String.raw`(?<operator>[;&|()\n])`,
    String.raw`(?<plain>[^\s'"\\;|&()#<>]+|[^])`,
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

/** Ends the current word: kept, or dropped when it is a redirection's target. */
function endWord(state) {
  if (state.word === null) return;
  if (state.target) state.target = false;
  else state.words.push(state.word);
  state.word = null;
}

/** What the lexer does at a token that is not part of a word. */
const BREAK = {
  space: endWord,
  operator: (state) => {
    endWord(state);
    if (state.words.length > 0) state.commands.push(state.words);
    state.words = [];
    state.target = false;
  },
  // A file descriptor right before the operator (`2>&1`) belongs to it; the next word is its target.
  redirect: (state) => {
    if (/^\d+$/.test(state.word ?? "")) state.word = null;
    endWord(state);
    state.target = true;
  },
  continuation: () => {},
  comment: () => {},
};

/** The simple commands of `command`, each as its words with quotes resolved. Pure. */
export function simpleCommands(command) {
  const state = { commands: [], words: [], word: null, target: false };
  for (const match of command.matchAll(TOKEN)) {
    const [kind, text] = Object.entries(match.groups).find(([, value]) => value !== undefined);
    if (Object.hasOwn(PIECE, kind)) state.word = (state.word ?? "") + PIECE[kind](text);
    else BREAK[kind](state);
  }
  BREAK.operator(state);
  return state.commands;
}

/** `--name=value` as `["--name", "value"]`; any other word as `[word, undefined]`. */
function splitFlag(word) {
  const eq = word.indexOf("=");
  return word.startsWith("-") && eq > 0 ? [word.slice(0, eq), word.slice(eq + 1)] : [word];
}

/** The index after the options of a command starting at `i`; `values` take the next word. */
function skipOptions(words, i, values = []) {
  let at = i;
  while (at < words.length && words[at].startsWith("-")) {
    if (words[at] === "--") return at + 1;
    const [flag, inline] = splitFlag(words[at]);
    at += values.includes(flag) && inline === undefined ? 2 : 1;
  }
  return at;
}

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const KEYWORDS = new Set(["!", "{", "}", "if", "then", "elif", "else", "do", "while", "until"]);

/** Commands that run the words after their options (and `operands` leading arguments). */
const WRAPPERS = {
  env: { values: ["-u", "--unset", "-C", "--chdir", "-S", "--split-string"], operands: 0 },
  exec: { values: ["-a"], operands: 0 },
  nice: { values: ["-n", "--adjustment"], operands: 0 },
  nohup: { values: [], operands: 0 },
  time: { values: ["-f", "--format", "-o", "--output"], operands: 0 },
  timeout: { values: ["-s", "--signal", "-k", "--kill-after"], operands: 1 },
};

/** The words from the command name on: assignments, keywords and wrappers with options dropped. */
function commandWords(words) {
  let i = 0;
  while (i < words.length) {
    if (ASSIGNMENT.test(words[i]) || KEYWORDS.has(words[i])) i++;
    else if (Object.hasOwn(WRAPPERS, words[i])) {
      const { values, operands } = WRAPPERS[words[i]];
      i = skipOptions(words, i + 1, values) + operands;
    } else break;
  }
  return words.slice(i);
}

/** The product gate's config; a `--config` naming another file runs another gate. */
const GATE_CONFIG = ".aletha/gate.json";
/** The script that takes the gate's flags directly: the launcher (#385). */
const GATE_SCRIPT = /^(\.\/)?tools\/gate\/launch\.mjs$/;
/**
 * The `test` row's script (#393), wherever it lives (`base/…`, `$ALETHA_GATE_JUDGE/…`): it runs
 * the whole suite of the tree its `--root` names, so only `--root` decides.
 */
const TEST_SCRIPT = /(^|\/)tools\/gate\/checks\/test\.mjs$/;
/** Scripts of the product CLI, whose `gate run` runs this checkout's `.aletha/gate.json`. */
const CLI_SCRIPT = /^(\.\/)?(tools\/vendor\/aletha\.mjs|packages\/cli\/src\/bin\.ts)$/;
/** The product CLI's bin, by name or path (`node_modules/.bin/aletha`). */
const CLI_BIN = /(^|\/)aletha$/;
const NODE_VALUES = ["-r", "--require", "--import", "--loader", "--experimental-loader"];
/** pnpm options that run the script in another directory or package: not this checkout's gate. */
const PNPM_ELSEWHERE = ["-C", "--dir", "-F", "--filter", "-r", "--recursive"];

/**
 * The words a `pnpm`/`npx` launcher runs: after its options and an optional subcommand of
 * `subcommands` with its options; null when an option runs them in another directory or package.
 */
function launched(rest, subcommands) {
  const start = skipOptions(rest, 0);
  if (rest.slice(0, start).some((w) => PNPM_ELSEWHERE.includes(splitFlag(w)[0]))) return null;
  if (!subcommands.includes(rest[start])) return rest.slice(start);
  return rest.slice(skipOptions(rest, start + 1));
}

/** The arguments after `gate run` of the product CLI's arguments `args`, or null. */
function cliGateArgs(args) {
  const gate = skipOptions(args, 0);
  if (args[gate] !== "gate") return null;
  const sub = skipOptions(args, gate + 1);
  return args[sub] === "run" ? args.slice(sub + 1) : null;
}

/**
 * The gate arguments of `node <options> <script> …`, or null for another script. The `test` row's
 * script reads as the gate with `--only test` and its own arguments (`--root`).
 */
function nodeGateArgs(rest) {
  const at = skipOptions(rest, 0, NODE_VALUES);
  const script = rest[at] ?? "";
  if (GATE_SCRIPT.test(script)) return rest.slice(at + 1);
  if (TEST_SCRIPT.test(posix.normalize(script)))
    return ["--only", TEST_CHECK.id, ...rest.slice(at + 1)];
  return CLI_SCRIPT.test(script) ? cliGateArgs(rest.slice(at + 1)) : null;
}

/**
 * The gate arguments of a command run directly, `words` from its name on: `node <script> …`, or
 * the product CLI's bin (`aletha gate run …`) or script path (`packages/cli/src/bin.ts` is
 * executable), or null.
 */
function directGateArgs(words) {
  if (words === null) return null;
  const [name = "", ...rest] = words;
  if (name === "node") return nodeGateArgs(rest);
  return CLI_BIN.test(name) || CLI_SCRIPT.test(name) ? cliGateArgs(rest) : null;
}

/** The gate arguments of `pnpm …`: the `gate` script (the launcher) or a direct command, or null. */
function pnpmGateArgs(rest) {
  const script = launched(rest, ["run"]);
  if (script?.[0] === "gate") return script.slice(1);
  return directGateArgs(launched(rest, ["exec"]));
}

/**
 * The arguments of a run of this checkout's gate, or null for anything else: `pnpm gate` (the
 * launcher), `node tools/gate/launch.mjs`, the `test` row's `node tools/gate/checks/test.mjs`, and
 * the product CLI's `gate run` (the vendored bundle, the sources, or the `aletha` bin), each also
 * through `pnpm exec` or `npx`.
 */
function gateArgs(words) {
  const [name, ...rest] = words;
  if (name === "pnpm") return pnpmGateArgs(rest);
  return directGateArgs(name === "npx" ? launched(rest, []) : words);
}

const checkIds = (value) =>
  (value ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter((id) => id !== "");

/** The flags that select checks or name the tree or config the gate runs on. */
const GATE_FLAGS = {
  "--only": (selection, value) => ({ ...selection, only: checkIds(value) }),
  "--phase": (selection, value) => ({ ...selection, phase: value ?? "" }),
  "--root": (selection, value) => ({ ...selection, root: value ?? "" }),
  "--config": (selection, value) => ({ ...selection, config: value ?? "" }),
};

/** `path` without `./` segments and trailing slashes; `.` for the working directory. */
const plainPath = (path) => posix.normalize(path).replace(/(.)\/+$/, "$1");

/**
 * The gate's selection as the launcher and the CLI parse it: the last `--only`, `--phase`, `--root`
 * and `--config` win; `elsewhere` when `--root` names another tree than the working directory or
 * `--config` another gate than `.aletha/gate.json`.
 */
export function gateSelection(args) {
  let selection = { only: null, phase: null, root: null, config: null };
  for (let i = 0; i < args.length; i++) {
    const [flag, inline] = splitFlag(args[i]);
    if (!Object.hasOwn(GATE_FLAGS, flag)) continue;
    const value = inline ?? args[++i];
    selection = GATE_FLAGS[flag](selection, value);
  }
  const { root, config } = selection;
  const elsewhere =
    (root !== null && plainPath(root) !== ".") ||
    (config !== null && plainPath(config) !== GATE_CONFIG);
  return { ...selection, elsewhere };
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
  if (selection.elsewhere) return null;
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
  const [name, ...rest] = words;
  const args = name === "pnpm" || name === "npx" ? launched(rest, ["exec", "dlx"]) : words;
  return args !== null && VITEST_BIN.test(args[0] ?? "") ? args.slice(1) : null;
}

/** Whether vitest's `args` run every test file: a test-running command and no file filter. */
function vitestRunsSuite(args) {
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

/** `words` as one shell command again, each word quoted where it needs to be. */
function shellText(words) {
  return words
    .map((w) => (/^[\w@%+=:,./-]+$/.test(w) ? w : `'${w.replaceAll("'", `'\\''`)}'`))
    .join(" ");
}

/**
 * The simple command of `command` that runs the test suite on this checkout, as text, with the
 * replacements the rule names, or null: this checkout's gate (`gateArgs`) with the `test` check
 * selected (no `--phase` and no `--only`, `--phase exec`, or an `--only` list with
 * `test` and no `--phase static`; `--root` is another tree, `--config` another gate), or vitest
 * without a file filter. A proof expecting a non-zero exit is a rejecting case and never
 * refused. Pure.
 */
function suiteRun(command, expectExit) {
  if (expectExit !== 0) return null;
  for (const words of simpleCommands(command).map(commandWords)) {
    const replacement = gateFinding(words) ?? vitestFinding(words);
    if (replacement !== null) return { named: `\`${shellText(words)}\``, replacement };
  }
  return null;
}

/**
 * Why `command`, captured as a proof expecting exit `expectExit`, is refused (`suiteRun`), or null
 * when it is not. Pure.
 */
export function proofRefusal(command, expectExit = 0) {
  const found = suiteRun(command, expectExit);
  if (found === null) return null;
  const { named, replacement } = found;
  return [
    `${named} runs the test suite on this checkout, and the exec gate already runs it once (\`gate-exec\` in CI, the pre-push hook in \`ship\`): no proof runs it again.`,
    `capture instead: ${replacement[0]}`,
    ...replacement.slice(1).map((line) => `  ${line}`),
    `A frozen criterion that names ${named} is captured with the replacement: no criteria change (\`coverage\` compares proof ids and the frozen criteria text, not commands); say so in summary.md under "Risks and deviations".`,
  ].join("\n");
}

/**
 * One line per stored run of `runs` (the bundle `file`) that the rule refuses (`suiteRun` of its
 * `command` and `expectExit`), naming the run, the command and the re-capture. Pure.
 */
export function storedRunRefusals(file, runs) {
  return runs.flatMap(({ id, command, expectExit }) => {
    const found = suiteRun(command, expectExit);
    if (found === null) return [];
    const capture = `node tools/evidence.mjs run ${id} "<claim>" -- <command>`;
    return [
      `${file}: ${id}: runs the test suite on this tree (${found.named}), which the exec gate already runs once; re-capture it with ${capture}, the command: ${found.replacement.join(" ")}; a frozen criterion that names it needs no criteria change (say so in summary.md)`,
    ];
  });
}
