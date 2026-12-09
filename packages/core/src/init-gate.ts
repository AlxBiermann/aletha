/**
 * The first gate of a repository that starts with Aletha (`aletha init`, PRD J1 step 5): what its
 * `.aletha/gate.json` and its ESLint config for the ratchet must contain, so the guardrail presets
 * start in baseline mode. Pure planners: they read and write no file; the caller reads the
 * repository, passes what it found, and writes the results. See docs/architecture/init-gate.md.
 */
import { CORRECTIONS_PATH } from "./correction.ts";
import { CHECK_ID, CHECK_ID_MESSAGE, DEFAULT_BASE } from "./gate-config.ts";

/** The ESLint config the `ratchet` row passes with `--config`; ESLint never discovers this name. */
export const RATCHET_ESLINT_CONFIG_PATH = "eslint.config.ratchet.mjs";

/**
 * The ESLint JSON report of the `ratchet` row, written anew by every run. One path per tree: two
 * runs at the same time in one tree can delete each other's report, and one of them is red.
 */
const ESLINT_REPORT = ".aletha/.cache/ratchet-eslint.json";

/**
 * The paths whose change on a branch lets the `ratchet` row admit a rule its base does not know
 * (`--admit-new-rules-if-changed`): the ratchet config, the manifest and every lockfile of
 * `PACKAGE_MANAGERS` (`init-detect.ts`, which imports from here) in its order, where a plugin
 * upgrade shows. The policy `init` writes protects each (`INITIAL_PROTECTED_PATHS`), so an
 * admission rides on a change a human merges.
 */
const ADMISSION_PATHS = [
  RATCHET_ESLINT_CONFIG_PATH,
  "package.json",
  "pnpm-lock.yaml",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
];

const JS_EXTENSIONS = ["js", "mjs", "cjs", "jsx"];
const TS_EXTENSIONS = ["ts", "mts", "cts", "tsx"];
const IGNORED = ["node_modules", "dist", "build", "out", ".next", ".angular", "coverage"];

/** The package scripts that become a check when the repository has them, in the gate's order. */
const SCRIPT_CHECKS = ["lint", "typecheck", "test"] as const;

/** The presets a stack adds to `node`, which every repository gets. */
const STACK_PRESETS = ["react", "electron"] as const;
export type InitPreset = (typeof STACK_PRESETS)[number];

const PRESETS_OF_STACK: Readonly<Record<string, readonly InitPreset[]>> = {
  "vite-react": ["react"],
  next: ["react"],
  electron: ["electron"],
};

/** One row of the planned gate config, in the form `.aletha/gate.json` holds it. */
export interface InitialGateCheck {
  readonly id: string;
  readonly run?: string;
  readonly edit?: string;
  readonly use?: string;
  readonly fix?: string;
  readonly phase?: "static";
}

/** The planned `.aletha/gate.json`: `JSON.stringify` it; `parseGateConfig` accepts the result. */
export interface InitialGateConfig {
  readonly schema: 1;
  readonly checks: readonly InitialGateCheck[];
}

/** How the target repository runs things; each a command line: one line, not blank. */
export interface RatchetCommandLines {
  /** The Aletha CLI, for example `pnpm exec aletha`. */
  readonly cli: string;
  /** The repository's ESLint, for example `pnpm exec eslint`. */
  readonly eslint: string;
}

/** A build tool's row of the planned gate, run in phase `exec`: each value one line, not blank. */
export interface InitialBuildCheck {
  readonly id: string;
  readonly run: string;
}

export interface InitialGateInput {
  /** The Aletha CLI, for example `pnpm exec aletha`. */
  readonly cli: string;
  /** The repository's ESLint, for example `pnpm exec eslint`; without it no `ratchet` row. */
  readonly eslint?: string;
  /**
   * The script names of the repository's `package.json` and the prefix that runs one, for example
   * `pnpm run`; without them no script rows (a root without `package.json`).
   */
  readonly scripts?: { readonly names: readonly string[]; readonly run: string };
  /** Whether the ratchet config judges TypeScript files too (`RatchetEslintInput.typescript`). */
  readonly typescript: boolean;
  /** The build tools' rows, in this order after the script rows; none when absent. */
  readonly buildChecks?: readonly InitialBuildCheck[];
}

export interface RatchetEslintInput {
  /** The presets on top of `node`: `presetsForStack(<detected stack>)`. */
  readonly presets: readonly string[];
  /** Whether TypeScript files are judged too, parsed with the parser of `typescript-eslint`. */
  readonly typescript: boolean;
  /** The module specifier the config imports the plugin from, for example `@aletha/eslint-plugin`. */
  readonly plugin: string;
}

/** The shell commands of baseline mode in the target repository, each one line. */
export interface RatchetCommands {
  /** The `ratchet` row: lint into a fresh report, then `ratchet check` against the baseline. */
  readonly check: string;
  /** Creates the first `.aletha/baseline.json` from the violations the repository has now. */
  readonly init: string;
  /** Lowers the baseline after a violation was removed. */
  readonly update: string;
  /** Writes the counts of a rule the baseline does not know: after a plugin upgrade, say. */
  readonly admit: string;
}

/** Input a planner refuses; `issues` holds one `<key>: <message>` line per problem. */
export class InitGateError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(issues.join("\n"));
    this.name = "InitGateError";
    this.issues = issues;
  }
}

const LINE_BREAK = /[\n\r\u2028\u2029]/;

/** One issue per key of `lines` whose value is blank, has a line break or a NUL byte. */
function lineIssues(lines: Readonly<Record<string, string>>): string[] {
  return Object.entries(lines).flatMap(([key, value]) => {
    if (value.trim() === "") return [`${key}: must not be blank`];
    if (LINE_BREAK.test(value) || value.includes("\0")) return [`${key}: must be one line`];
    return [];
  });
}

function refuse(issues: readonly string[]): void {
  if (issues.length > 0) throw new InitGateError(issues);
}

/**
 * The presets the ratchet config adds to `node` for a detected stack: `react` for `vite-react` and
 * `next`, `electron` for `electron`, none for `node` or a stack no preset covers.
 */
export function presetsForStack(stack: string): readonly InitPreset[] {
  return Object.hasOwn(PRESETS_OF_STACK, stack) ? (PRESETS_OF_STACK[stack] ?? []) : [];
}

/**
 * The extensions of the files the ratchet config judges; its `files` and the `edit` command's
 * filter must agree, or `ratchet check --files` refuses a file ESLint did not lint.
 */
function sourceExtensions(typescript: boolean): readonly string[] {
  return [...JS_EXTENSIONS, ...(typescript ? TS_EXTENSIONS : [])];
}

/**
 * ESLint with the ratchet config over `targets` into `report`. ESLint's exit 1 (it found
 * violations) passes on, the ratchet judges them; any other failure (exit 2: a crash, a config
 * that does not load) ends the command red.
 */
function eslintInto(eslint: string, report: string, targets: string): string {
  const lint = `${eslint} --config ${RATCHET_ESLINT_CONFIG_PATH} --format json --output-file ${report} ${targets}`;
  return `{ ${lint} || [ "$?" -eq 1 ]; }`;
}

/**
 * `eslintInto` over the whole tree into a fresh `ESLINT_REPORT`. The old report goes first, so an
 * earlier run's is never read. An exit 1 that left no report (an `eslint` that is not installed)
 * is red in the ratchet, which finds none.
 */
function lintIntoReport(eslint: string): string {
  return `mkdir -p .aletha/.cache && rm -f ${ESLINT_REPORT} && ${eslintInto(eslint, ESLINT_REPORT, ".")}`;
}

/**
 * The commands of baseline mode for a repository whose CLI and ESLint run as `cli` and `eslint`:
 * the `ratchet` row of the gate, the command that creates the first baseline (what `init` prints
 * as the next step), the one that lowers it, and the one that admits a new rule's counts. Each
 * runs in the repository root under `sh`. The row admits a rule its base does not know only on a
 * branch that changes one of `ADMISSION_PATHS`.
 * Throws an `InitGateError` for a blank or multi-line `cli` or `eslint`.
 */
export function ratchetCommands({ cli, eslint }: RatchetCommandLines): RatchetCommands {
  refuse(lineIssues({ cli, eslint }));
  const lint = lintIntoReport(eslint.trim());
  const ratchet = `${cli.trim()} ratchet`;
  const admission = `--admit-new-rules-if-changed ${ADMISSION_PATHS.join(" ")}`;
  return {
    check: `${lint} && ${ratchet} check --eslint-json ${ESLINT_REPORT} --base ${DEFAULT_BASE} ${admission}`,
    init: `${lint} && ${ratchet} update --init --eslint-json ${ESLINT_REPORT}`,
    update: `${lint} && ${ratchet} update --eslint-json ${ESLINT_REPORT}`,
    admit: `${lint} && ${ratchet} update --eslint-json ${ESLINT_REPORT} --admit-new-rules`,
  };
}

/**
 * The `edit` of the `ratchet` row, run by `gate run --edited` and the edit hook: the edited files
 * the ratchet config judges (an existing file with one of its extensions, outside the folders it
 * ignores) become the positional parameters; with none it ends green, nothing judged. Otherwise
 * ESLint lints them alone (`--no-warn-ignored`: a file the config ignores leaves no result) into
 * a report of this run's own (`mktemp`, removed on exit), so edit runs at the same time cannot
 * read or delete each other's, and `ratchet check --files` judges each file against its own
 * baseline entries. An `eslint` that is not installed leaves the report empty, which the ratchet
 * refuses. The filter matters: `ratchet check --files` refuses a listed file ESLint did not
 * report, so a file the config does not judge would turn the row red.
 */
function ratchetEdit({ cli, eslint }: RatchetCommandLines, typescript: boolean): string {
  const ignored = [...IGNORED.flatMap((dir) => [`${dir}/*`, `*/${dir}/*`]), ".aletha/*"];
  const sources = sourceExtensions(typescript).map((extension) => `*.${extension}`);
  const select = `set -- && for f in {files}; do [ -f "$f" ] || continue; case "$f" in ${ignored.join("|")}) ;; ${sources.join("|")}) set -- "$@" "$f" ;; esac; done`;
  const report = `mkdir -p .aletha/.cache && r=$(mktemp .aletha/.cache/ratchet-eslint-edit.XXXXXX) && trap 'rm -f "$r"' EXIT`;
  const lint = eslintInto(`${eslint.trim()} --no-warn-ignored`, '"$r"', '"$@"');
  const check = `${cli.trim()} ratchet check --files "$@" --eslint-json "$r"`;
  return `${select} && if [ "$#" -gt 0 ]; then ${report} && ${lint} && ${check}; fi`;
}

const NO_VERIFY_SKILL =
  "a repository without a verify-<app> skill has no feature map yet: run the `create-verification-skill` skill in your harness";

/** The built-in rows, each with a `fix` an adopting repository can follow where the default cannot. */
function builtinChecks(cli: string): InitialGateCheck[] {
  return [
    { id: "skills", use: "aletha/skills" },
    {
      id: "corrections",
      use: "aletha/corrections",
      fix: `${CORRECTIONS_PATH} is missing: create it empty; a line that is refused: each line is one JSON object, written with \`${cli} correct add --class <class> --source <url> --note <sentence>\`, not by hand`,
    },
    {
      id: "feature-map",
      use: "aletha/map-lint",
      fix: `${NO_VERIFY_SKILL}; otherwise repair what each finding names in the map file: frontmatter (covers, last_verified, status), the four H2 sections in order, no placeholders`,
    },
    {
      id: "map-drift",
      use: "aletha/map-drift",
      fix: `${NO_VERIFY_SKILL}; otherwise update each named map file, drive its feature again with \`${cli} verify drive <feature> --record\`, and commit the map with the change`,
    },
  ];
}

/** The `ratchet` row (`static`), the only row with an `edit` command (`ratchetEdit`). */
function ratchetCheck(lines: RatchetCommandLines, typescript: boolean): InitialGateCheck {
  const commands = ratchetCommands(lines);
  return {
    id: "ratchet",
    run: commands.check,
    edit: ratchetEdit(lines, typescript),
    phase: "static",
    fix: `ESLint did not run or left no report: install eslint and every package ${RATCHET_ESLINT_CONFIG_PATH} imports; no baseline yet: create it with \`${commands.init}\` and commit .aletha/baseline.json; a count above the baseline: each finding's message names its fix, apply it at the cause; after a violation was removed, lower the baseline with \`${commands.update}\`; after upgrading eslint-plugin-aletha or turning a rule on in ${RATCHET_ESLINT_CONFIG_PATH}, admit the new rule's existing violations with \`${commands.admit}\` and commit .aletha/baseline.json in the same change`,
  };
}

/** The issue of a one-line build row `id`: not kebab-case as the gate requires, or in `ids`. */
function idIssues(key: string, id: string, ids: ReadonlySet<string>): string[] {
  if (!CHECK_ID.test(id)) return [`${key}.id: ${CHECK_ID_MESSAGE}`];
  return ids.has(id) ? [`${key}.id: ${JSON.stringify(id)} repeats the id of another row`] : [];
}

/**
 * One issue per build row whose `id` or `run` is blank or more than one line, whose `id` is not
 * kebab-case, or whose `id` repeats one of `taken` (the other rows' ids) or an earlier build row's.
 */
function buildCheckIssues(
  buildChecks: readonly InitialBuildCheck[],
  taken: readonly string[],
): string[] {
  const ids = new Set(taken);
  return buildChecks.flatMap(({ id, run }, index) => {
    const key = `buildChecks.${String(index)}`;
    const trimmed = id.trim();
    const idLine = lineIssues({ [`${key}.id`]: id });
    const issues = idLine.length > 0 ? idLine : idIssues(key, trimmed, ids);
    ids.add(trimmed);
    return [...issues, ...lineIssues({ [`${key}.run`]: run })];
  });
}

/**
 * The first `.aletha/gate.json` of a repository: one row per script among `lint`, `typecheck` and
 * `test` it has (`scripts`), then the build tools' rows as given (both phase `exec`: they run its
 * code), the `ratchet` row (`static`) when `eslint` is given, then the built-ins `skills`,
 * `corrections`, `feature-map` and `map-drift`. Only the `ratchet` row has an `edit` command: a
 * package script and a build tool take no file list, and a built-in has none. No `budgetSeconds`
 * and no `stop`: the product's defaults apply. Throws an `InitGateError` for a blank or multi-line
 * `scripts.run`, `cli` or `eslint`, and for a build row whose `id` or `run` is blank or more than
 * one line, or whose `id` is not kebab-case or repeats another row's.
 */
export function initialGateConfig(input: InitialGateInput): InitialGateConfig {
  const { scripts, cli, eslint, typescript, buildChecks = [] } = input;
  refuse(
    lineIssues({
      ...(scripts === undefined ? {} : { "scripts.run": scripts.run }),
      cli,
      ...(eslint === undefined ? {} : { eslint }),
    }),
  );
  const scriptChecks =
    scripts === undefined
      ? []
      : SCRIPT_CHECKS.filter((script) => scripts.names.includes(script)).map((script) => ({
          id: script,
          run: `${scripts.run.trim()} ${script}`,
        }));
  const tail = [
    ...(eslint === undefined ? [] : [ratchetCheck({ cli, eslint }, typescript)]),
    ...builtinChecks(cli.trim()),
  ];
  refuse(
    buildCheckIssues(
      buildChecks,
      [...scriptChecks, ...tail].map(({ id }) => id),
    ),
  );
  const buildRows = buildChecks.map((check) => ({ id: check.id.trim(), run: check.run.trim() }));
  return { schema: 1, checks: [...scriptChecks, ...buildRows, ...tail] };
}

function isInitPreset(preset: string): preset is InitPreset {
  return (STACK_PRESETS as readonly string[]).includes(preset);
}

/** The known presets among `presets`, each once, in the order of `STACK_PRESETS`; refuses others. */
function stackPresets(presets: readonly string[]): readonly InitPreset[] {
  const unknown = presets.filter((preset) => !isInitPreset(preset));
  refuse(
    unknown.map(
      (preset) =>
        `presets: unknown preset ${JSON.stringify(preset)}; known: ${STACK_PRESETS.join(", ")} (node and test are always applied)`,
    ),
  );
  return STACK_PRESETS.filter((preset) => presets.includes(preset));
}

/** `key: [` … `],` with one quoted entry per line, the way Prettier breaks a long array. */
function arrayLines(indent: string, key: string, entries: readonly string[]): string[] {
  return [
    `${indent}${key}: [`,
    ...entries.map((entry) => `${indent}  ${JSON.stringify(entry)},`),
    `${indent}],`,
  ];
}

/**
 * The text of `eslint.config.ratchet.mjs`: the `node` preset of the plugin plus `presets` on every
 * source file, and only the `test` preset on test files (`*.test.*`, `*.spec.*` with a source
 * extension). With `typescript`, TypeScript files are judged too and every file is parsed with
 * the parser of `typescript-eslint`. `noInlineConfig`: an `eslint-disable` comment cannot hide a
 * violation. The text holds no comment, since the config lints itself, and is laid out as Prettier
 * with its defaults leaves it. Throws an `InitGateError` for a blank or multi-line `plugin` and
 * for a preset other than `react` and `electron`.
 */
export function ratchetEslintConfig({ presets, typescript, plugin }: RatchetEslintInput): string {
  refuse(lineIssues({ plugin }));
  const stack = stackPresets(presets);
  const extensions = sourceExtensions(typescript).join(",");
  const ignores = [...IGNORED.map((dir) => `**/${dir}/**`), ".aletha/**"];
  return [
    ...(typescript ? ['import tseslint from "typescript-eslint";'] : []),
    `import aletha from ${JSON.stringify(plugin.trim())};`,
    "",
    `const SOURCE_FILES = ["**/*.{${extensions}}"];`,
    `const TEST_FILES = ["**/*.{test,spec}.{${extensions}}"];`,
    "const LANGUAGE = {",
    ...(typescript ? ["  parser: tseslint.parser,"] : []),
    "  parserOptions: { ecmaFeatures: { jsx: true } },",
    "};",
    "",
    "export default [",
    "  {",
    ...arrayLines("    ", "ignores", ignores),
    "  },",
    "  { linterOptions: { noInlineConfig: true } },",
    "  {",
    "    files: SOURCE_FILES,",
    "    ignores: TEST_FILES,",
    "    languageOptions: LANGUAGE,",
    "    plugins: { aletha },",
    "    rules: {",
    ...["node", ...stack].map((preset) => `      ...aletha.configs.${preset}.rules,`),
    "    },",
    "  },",
    "  {",
    "    files: TEST_FILES,",
    "    languageOptions: LANGUAGE,",
    "    plugins: { aletha },",
    "    rules: { ...aletha.configs.test.rules },",
    "  },",
    "];",
    "",
  ].join("\n");
}
