/**
 * The first gate of a repository that starts with Aletha (`aletha init`, PRD J1 step 5): what its
 * `.aletha/gate.json` and its ESLint config for the ratchet must contain, so the guardrail presets
 * start in baseline mode. Pure planners: they read and write no file; the caller reads the
 * repository, passes what it found, and writes the results. See docs/architecture/init-gate.md.
 */
import { CORRECTIONS_PATH } from "./correction.ts";
import { DEFAULT_BASE } from "./gate-config.ts";
import { buildCheckIssues, checkedSteps, lineIssues, refuse } from "./init-gate-validation.ts";
import type { InitialBuildCheck, RatchetCommandLines } from "./init-gate-validation.ts";
import { admissionArgument, reportsFolder, stepIntoReports } from "./init-sarif-step.ts";
import type { SarifStep } from "./init-sarif-step.ts";

export { InitGateError } from "./init-gate-validation.ts";
export type { InitialBuildCheck, RatchetCommandLines } from "./init-gate-validation.ts";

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

/**
 * The folder every stack's linter config for the ratchet lives in: an admission path whenever a
 * SARIF step is given, protected by the policy `init` writes (`INITIAL_PROTECTED_PATHS`).
 */
const RATCHET_CONFIG_FOLDER = ".aletha/ratchet";

const JS_EXTENSIONS = ["js", "mjs", "cjs", "jsx"];
const TS_EXTENSIONS = [...JS_EXTENSIONS, "ts", "mts", "cts", "tsx"];
/**
 * Dependency and build-output folders the ratchet never judges, at any depth (with `.aletha` at
 * the root): the ESLint config, the edit filter and the lint presets' configs ignore them alike.
 */
export const RATCHET_IGNORED_FOLDERS: readonly string[] = [
  "node_modules",
  "dist",
  "build",
  "out",
  ".next",
  ".angular",
  ".nuxt",
  ".output",
  ".vinxi",
  "coverage",
];

/** The package scripts that become a check when the repository has them, in the gate's order. */
const SCRIPT_CHECKS = ["lint", "typecheck", "test"] as const;

/** The presets a stack adds to `node`, which every repository gets. */
const STACK_PRESETS = ["react", "electron", "solid", "angular", "vue"] as const;
export type InitPreset = (typeof STACK_PRESETS)[number];

const PRESETS_OF_STACK: Readonly<Record<string, readonly InitPreset[]>> = {
  "vite-react": ["react"],
  next: ["react"],
  electron: ["electron"],
  solid: ["solid"],
  angular: ["angular"],
  vue: ["vue"],
  nuxt: ["vue"],
};

interface TemplatePreset {
  readonly extension: string;
  readonly typescript?: boolean;
  /** Local binding to module specifier, also the install order. */
  readonly imports: Readonly<Record<string, string>>;
  /** Single-file components share source rules; standalone templates supply their own. */
  readonly source?: boolean;
  readonly entries: (ts: boolean) => string;
}

/**
 * vue-eslint-parser falls back to `js` for other languages, including jsx and tsx. Only plain
 * `lang="ts"` must override the source config's JSX flag: otherwise `<number>1` starts a tag.
 */
const VUE_PARSERS = `
        parser: {
          js: tseslint.parser,
          ts: {
            parseForESLint(code, options) {
              const ecmaFeatures = { ...options.ecmaFeatures, jsx: false };
              const ts = { ...options, ecmaFeatures };
              return tseslint.parser.parseForESLint(code, ts);
            },
          },
        },`;

const TEMPLATE_PRESETS: Partial<Record<InitPreset, TemplatePreset>> = {
  angular: {
    extension: "html",
    typescript: true,
    imports: {
      templateParser: "@angular-eslint/template-parser",
      angularTemplate: "@angular-eslint/eslint-plugin-template",
    },
    entries: () => `  {
    files: ["**/*.ts"],
    processor: angularTemplate.processors["extract-inline-html"],
  },
  {
    files: ["**/*.html"],
    languageOptions: { parser: templateParser },
    plugins: { aletha },
    rules: { ...aletha.configs.node.rules },
  },`,
  },
  vue: {
    extension: "vue",
    imports: { vueParser: "vue-eslint-parser" },
    source: true,
    entries: (ts) => `  {
    files: ["**/*.vue"],
    languageOptions: {
      parser: vueParser,
      parserOptions: {${ts ? VUE_PARSERS : ""}
        extraFileExtensions: [".vue"],
      },
    },
  },`,
  },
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

/** File selection shared by both gate modes and their ESLint install instructions. */
export interface RatchetSources {
  readonly typescript: boolean;
  readonly presets?: readonly InitPreset[];
}

export interface InitialGateInput extends RatchetSources {
  /** The Aletha CLI, for example `pnpm exec aletha`. */
  readonly cli: string;
  /** The repository's ESLint, for example `pnpm exec eslint`; without it no `ratchet` row. */
  readonly eslint?: string;
  /**
   * The script names of the repository's `package.json` and the prefix that runs one, for example
   * `pnpm run`; without them no script rows (a root without `package.json`).
   */
  readonly scripts?: { readonly names: readonly string[]; readonly run: string };
  /** The build tools' rows, in this order after the script rows; none when absent. */
  readonly buildChecks?: readonly InitialBuildCheck[];
  /** The ratchet's SARIF linters (`RatchetCommandLines.sarifSteps`); none when absent. */
  readonly sarifSteps?: readonly SarifStep[];
}

export interface RatchetEslintInput {
  /** The presets on top of `node`: `presetsForStacks` of the detected stack names. */
  readonly presets: readonly string[];
  /** Whether TypeScript files are judged too, parsed with the parser of `typescript-eslint`. */
  readonly typescript: boolean;
  /** The module specifier the config imports the plugin from, for example `@aletha/eslint-plugin`. */
  readonly plugin: string;
}

/** The shell commands of baseline mode in the target repository, each one line. */
export interface RatchetCommands {
  /** The `ratchet` row: ESLint and the `static` steps, then `ratchet check`; absent without both. */
  readonly check?: string;
  /** The `ratchet-exec` row: the `exec` steps, then `ratchet check`; absent without one. */
  readonly checkExec?: string;
  /** Creates the first `.aletha/baseline.json` from the violations the repository has now. */
  readonly init: string;
  /** Lowers the baseline after a violation was removed. */
  readonly update: string;
  /** Writes the counts of a rule the baseline does not know: after a plugin upgrade, say. */
  readonly admit: string;
}

/** The presets for one detected stack; none for `node` or a stack no preset covers. */
export function presetsForStack(stack: string): readonly InitPreset[] {
  return Object.hasOwn(PRESETS_OF_STACK, stack) ? (PRESETS_OF_STACK[stack] ?? []) : [];
}

/** Every preset requested by a matching stack, once in config order, not detection order. */
export function presetsForStacks(stacks: readonly string[]): readonly InitPreset[] {
  return STACK_PRESETS.filter((preset) =>
    stacks.some((stack) => presetsForStack(stack).includes(preset)),
  );
}

/** Inline templates need TypeScript even at a workspace root without its own tsconfig. */
function languages({ typescript, presets = [] }: RatchetSources) {
  const templates = presets.flatMap((preset) => TEMPLATE_PRESETS[preset] ?? []);
  const ts = typescript || templates.some((template) => template.typescript);
  return { templates, ts, scripts: ts ? TS_EXTENSIONS : JS_EXTENSIONS };
}

/** All the files ESLint judges, including templates which have a separate parser and rules. */
export function sourceExtensions(sources: RatchetSources): readonly string[] {
  const { scripts, templates } = languages(sources);
  return [...scripts, ...templates.map(({ extension }) => extension)];
}

/** Packages the config imports in addition to the Aletha plugin. */
export function ratchetDependencies(sources: RatchetSources): readonly string[] {
  const { ts, templates } = languages(sources);
  const imports = templates.flatMap((template) => Object.values(template.imports));
  return ts ? ["typescript-eslint", ...imports] : imports;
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

/** What one `ratchet` call reads: the commands that write its input, and the options naming it. */
interface RatchetInput {
  readonly run: string;
  readonly reports: string;
}

/**
 * ESLint (when given) and `steps`, then their reports: `--eslint-json` and one `--sarif` glob per
 * step. A step that wrote no log leaves its glob as it is, which the ratchet refuses as a missing
 * file: a step cannot fail open.
 */
function ratchetInput(eslint: string | undefined, steps: readonly SarifStep[]): RatchetInput {
  const lint = eslint === undefined ? [] : [lintIntoReport(eslint)];
  const json = eslint === undefined ? [] : [`--eslint-json ${ESLINT_REPORT}`];
  const sarif = steps.map(({ id }) => `${reportsFolder(id)}/*.sarif`);
  return {
    run: [...lint, ...steps.map(stepIntoReports)].join(" && "),
    reports: [...json, ...(sarif.length === 0 ? [] : [`--sarif ${sarif.join(" ")}`])].join(" "),
  };
}

/**
 * With ESLint `ADMISSION_PATHS`, then with any step `.aletha/ratchet` and each step's paths, each
 * once: a root without ESLint admits nothing on its npm files.
 */
function admissionPaths(eslint: boolean, steps: readonly SarifStep[]): readonly string[] {
  const npm = eslint ? ADMISSION_PATHS : [];
  if (steps.length === 0) return npm;
  const paths = steps.flatMap(({ admission }) => admission);
  return [...new Set([...npm, RATCHET_CONFIG_FOLDER, ...paths])];
}

/**
 * The commands of baseline mode for a repository whose CLI runs as `cli`, with ESLint as `eslint`
 * and the linters `sarifSteps`: the `ratchet` row (ESLint and the `static` steps) and the
 * `ratchet-exec` row (the `exec` steps) of the gate, each absent without its input, and the
 * commands that create the first baseline (what `init` prints as the next step), lower it, and
 * admit a new rule's counts, which run every tool of both rows, so one baseline holds them all.
 * Each runs in the repository root under `sh`. A row admits a rule its base does not know only on
 * a branch that changes one of `admissionPaths`.
 * Throws an `InitGateError` for a blank or multi-line `cli` or `eslint`, neither `eslint` nor a
 * step, and a step `checkedSteps` refuses, one issue per key.
 */
export function ratchetCommands(
  lines: RatchetCommandLines & { readonly eslint: string },
): RatchetCommands & { readonly check: string };
export function ratchetCommands(lines: RatchetCommandLines): RatchetCommands;
export function ratchetCommands(lines: RatchetCommandLines): RatchetCommands {
  const steps = checkedSteps(lines);
  const eslint = lines.eslint?.trim();
  const ratchet = `${lines.cli.trim()} ratchet`;
  const admitted = admissionPaths(eslint !== undefined, steps);
  const admission = `--admit-new-rules-if-changed ${admitted.map(admissionArgument).join(" ")}`;
  const check = ({ run, reports }: RatchetInput) =>
    `${run} && ${ratchet} check ${reports} --base ${DEFAULT_BASE} ${admission}`;
  const statics = steps.filter(({ phase }) => phase === "static");
  const execs = steps.filter(({ phase }) => phase === "exec");
  const all = ratchetInput(eslint, steps);
  return {
    ...(eslint === undefined && statics.length === 0
      ? {}
      : { check: check(ratchetInput(eslint, statics)) }),
    ...(execs.length === 0 ? {} : { checkExec: check(ratchetInput(undefined, execs)) }),
    init: `${all.run} && ${ratchet} update --init ${all.reports}`,
    update: `${all.run} && ${ratchet} update ${all.reports}`,
    admit: `${all.run} && ${ratchet} update ${all.reports} --admit-new-rules`,
  };
}

/** Both gate modes must select exactly the files ESLint will report to `ratchet check --files`. */
export function ratchetEditFilter(input: RatchetSources): string {
  const ignored = [
    ...RATCHET_IGNORED_FOLDERS.flatMap((dir) => [`${dir}/*`, `*/${dir}/*`]),
    ".aletha/*",
  ];
  const sources = sourceExtensions(input).map((extension) => `*.${extension}`);
  return `set -- && for f in {files}; do [ -f "$f" ] || continue; case "$f" in ${ignored.join("|")}) ;; ${sources.join("|")}) set -- "$@" "$f" ;; esac; done`;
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
function ratchetEdit(cli: string, eslint: string, input: RatchetSources): string {
  const select = ratchetEditFilter(input);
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

/** How the tools of `steps` that name an `install` are added, as ` (<id> with <install>)`; or "". */
function installHint(steps: readonly SarifStep[]): string {
  const named = steps.flatMap(({ id, install }) =>
    install === undefined ? [] : [`${id} with ${install}`],
  );
  return named.length === 0 ? "" : ` (${named.join("; ")})`;
}

/**
 * The `fix` of a ratchet row over ESLint (when `eslint`) and `steps`: what to repair when a tool
 * did not run, with each step's `install`, and the three baseline commands of `commands`.
 */
function ratchetFix(
  eslint: boolean,
  steps: readonly SarifStep[],
  commands: RatchetCommands,
): string {
  const ids = steps.map(({ id }) => id).join(", ");
  const failed = [
    ...(eslint
      ? [
          `ESLint did not run or left no report: install eslint and every package ${RATCHET_ESLINT_CONFIG_PATH} imports`,
        ]
      : []),
    ...(steps.length === 0
      ? []
      : [
          `a SARIF step (${ids}) failed or wrote no log into its .aletha/.cache/ratchet-<id>/, which the ratchet names as a missing file: run it alone, install its tool${installHint(steps)} and repair its config`,
        ]),
  ];
  const upgraded = [
    ...(eslint
      ? [`upgrading eslint-plugin-aletha or turning a rule on in ${RATCHET_ESLINT_CONFIG_PATH}`]
      : []),
    ...(steps.length === 0
      ? []
      : [`upgrading the tool of a SARIF step (${ids}) or turning a rule on in its config`]),
  ];
  return [
    ...failed,
    `no baseline yet: create it with \`${commands.init}\` and commit .aletha/baseline.json`,
    "a count above the baseline: each finding's message names its fix, apply it at the cause",
    `after a violation was removed, lower the baseline with \`${commands.update}\``,
    `after ${upgraded.join(" or ")}, admit the new rule's existing violations with \`${commands.admit}\` and commit .aletha/baseline.json in the same change`,
  ].join("; ");
}

/**
 * The ratchet's rows, each left out without its input: `ratchet-exec` (phase `exec`) over the
 * `exec` steps, then `ratchet` (`static`) over ESLint and the `static` steps. Only `ratchet` with
 * ESLint has an `edit` command (`ratchetEdit`, ESLint's alone): `ratchet check --files` refuses
 * `--sarif`.
 */
function ratchetRows(input: InitialGateInput): InitialGateCheck[] {
  const { cli, eslint, sarifSteps = [] } = input;
  if (eslint === undefined && sarifSteps.length === 0) return [];
  const commands = ratchetCommands(input);
  const { check, checkExec } = commands;
  const ofPhase = (phase: SarifStep["phase"]) => sarifSteps.filter((step) => step.phase === phase);
  const edit = eslint === undefined ? {} : { edit: ratchetEdit(cli, eslint, input) };
  const fix = ratchetFix(eslint !== undefined, ofPhase("static"), commands);
  return [
    ...(checkExec === undefined
      ? []
      : [
          { id: "ratchet-exec", run: checkExec, fix: ratchetFix(false, ofPhase("exec"), commands) },
        ]),
    ...(check === undefined
      ? []
      : [{ id: "ratchet", run: check, ...edit, phase: "static" as const, fix }]),
  ];
}

/**
 * The first `.aletha/gate.json` of a repository: one row per script among `lint`, `typecheck` and
 * `test` it has (`scripts`), then the build tools' rows as given (both phase `exec`: they run its
 * code), the ratchet's rows (`ratchetRows`: `ratchet-exec` with an `exec` step, `ratchet` with
 * `eslint` or a `static` step), then the built-ins `skills`, `corrections`, `feature-map` and
 * `map-drift`. Only the `ratchet` row with ESLint has an `edit` command: a package script and a
 * build tool take no file list, and a built-in has none. No `budgetSeconds` and no `stop`: the
 * product's defaults apply. Throws an `InitGateError` for a blank or multi-line `scripts.run`,
 * `cli` or `eslint`, for a SARIF step `ratchetCommands` refuses, and for a build row whose `id`,
 * `run` or `fix` is blank or more than one line, or whose `id` is not kebab-case or repeats
 * another row's.
 */
export function initialGateConfig(input: InitialGateInput): InitialGateConfig {
  const { scripts, cli, eslint, buildChecks = [] } = input;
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
  const tail = [...ratchetRows(input), ...builtinChecks(cli.trim())];
  refuse(
    buildCheckIssues(
      buildChecks,
      [...scriptChecks, ...tail].map(({ id }) => id),
    ),
  );
  const buildRows = buildChecks.map(({ id, run, fix }) => ({
    id: id.trim(),
    run: run.trim(),
    ...(fix === undefined ? {} : { fix: fix.trim() }),
  }));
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
 * extension). TypeScript is enabled by detection or a preset; templates use their own parser.
 * `noInlineConfig`: an `eslint-disable` comment cannot hide a
 * violation. The text holds no comment, since the config lints itself, and is laid out as Prettier
 * with its defaults leaves it. Throws an `InitGateError` for a blank or multi-line `plugin` and
 * for a preset outside `STACK_PRESETS`.
 */
export function ratchetEslintConfig({ presets, typescript, plugin }: RatchetEslintInput): string {
  refuse(lineIssues({ plugin }));
  const stack = stackPresets(presets);
  const { ts, templates, scripts } = languages({ typescript, presets: stack });
  const extensions = scripts.join(",");
  const sources = [`"**/*.{${extensions}}"`];
  for (const { source, extension } of templates) if (source) sources.push(`"**/*.${extension}"`);
  const ignores = [...RATCHET_IGNORED_FOLDERS.map((dir) => `**/${dir}/**`), ".aletha/**"];
  return [
    ...(ts ? ['import tseslint from "typescript-eslint";'] : []),
    ...templates.flatMap(({ imports }) =>
      Object.entries(imports).map(([name, spec]) => `import ${name} from "${spec}";`),
    ),
    `import aletha from ${JSON.stringify(plugin.trim())};`,
    "",
    `const SOURCE_FILES = [${sources.join(", ")}];`,
    `const TEST_FILES = ["**/*.{test,spec}.{${extensions}}"];`,
    "const LANGUAGE = {",
    ...(ts ? ["  parser: tseslint.parser,"] : []),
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
    ...templates.map(({ entries }) => entries(ts)),
    "];",
    "",
  ].join("\n");
}
