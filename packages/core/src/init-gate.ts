/**
 * The first gate of a repository that starts with Aletha (`aletha init`, PRD J1 step 5): what its
 * `.aletha/gate.json` and its ESLint config for the ratchet must contain, so the guardrail presets
 * start in baseline mode. Pure planners: they read and write no file; the caller reads the
 * repository, passes what it found, and writes the results. See docs/architecture/init-gate.md.
 */
import { CORRECTIONS_PATH } from "./correction.ts";
import { CHECK_ID, CHECK_ID_MESSAGE, DEFAULT_BASE } from "./gate-config.ts";
import { INITIAL_PROTECTED_PATHS } from "./init-policy.ts";
import { protectedFiles } from "./policy-paths.ts";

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

/** What a SARIF step's `run` writes its logs into; the planner puts the step's own folder there. */
const REPORTS = "{reports}";

const SARIF_PHASES = ["static", "exec"] as const;

/**
 * A linter of the ratchet that writes SARIF (`docs/architecture/init-gate.md`, "SARIF steps"):
 * `run` writes one or more `*.sarif` logs into the folder `{reports}` stands for (with its trailing
 * slash), exits 0 when the tool analysed the tree, whatever it found, and non-zero when it did not
 * (no pipe that drops the tool's exit); `phase` is `static` when the tool runs no code of the
 * repository, `exec` when it compiles or loads it; `admission` lists the files whose change on a
 * branch admits the tool's new rules (its config, the file pinning its version), each protected by
 * `INITIAL_PROTECTED_PATHS`.
 */
export interface SarifStep {
  readonly id: string;
  readonly run: string;
  readonly phase: (typeof SARIF_PHASES)[number];
  readonly admission: readonly string[];
}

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
  /** The repository's ESLint, for example `pnpm exec eslint`; optional with a SARIF step. */
  readonly eslint?: string;
  /** The linters that write SARIF, in this order after ESLint; none when absent. */
  readonly sarifSteps?: readonly SarifStep[];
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
  /** The ratchet's SARIF linters (`RatchetCommandLines.sarifSteps`); none when absent. */
  readonly sarifSteps?: readonly SarifStep[];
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

/** The folder a SARIF step's logs go to, deleted and created anew before each run of the step. */
function reportsFolder(id: string): string {
  return `.aletha/.cache/ratchet-${id}`;
}

/**
 * `step`'s `run` with its folder (`reportsFolder`) for `{reports}`, in a subshell, so a `cd`, `||`
 * or `;` in it stays its own. The old folder goes first, so an earlier run's logs are never read;
 * a non-zero exit ends the command red.
 */
function stepIntoReports({ id, run }: SarifStep): string {
  const folder = reportsFolder(id);
  return `rm -rf ${folder} && mkdir -p ${folder} && ( ${run.trim().replaceAll(REPORTS, `${folder}/`)} )`;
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

/** `ADMISSION_PATHS`, then with any step `.aletha/ratchet` and each step's paths: each once. */
function admissionPaths(steps: readonly SarifStep[]): readonly string[] {
  if (steps.length === 0) return ADMISSION_PATHS;
  const paths = steps.flatMap(({ admission }) => admission);
  return [...new Set([...ADMISSION_PATHS, RATCHET_CONFIG_FOLDER, ...paths])];
}

/** Whether git reads `path` as a file below the root: no empty, `.` or `..` segment, no leading `-`. */
function isRepoPath(path: string): boolean {
  const segments = path.split("/");
  return (
    !path.startsWith("-") && segments.every((s) => /^[\w.@+-]+$/.test(s) && !/^\.\.?$/.test(s))
  );
}

/** The issue of a step's `id` at `key`: blank, multi-line, not kebab-case, or one of `ids`. */
function stepIdIssues(key: string, id: string, ids: ReadonlySet<string>): string[] {
  const line = lineIssues({ [key]: id });
  if (line.length > 0) return line;
  if (!CHECK_ID.test(id)) return [`${key}: ${CHECK_ID_MESSAGE}`];
  return ids.has(id) ? [`${key}: ${JSON.stringify(id)} repeats the id of another step`] : [];
}

/** The issue of a step's `run` at `key`: blank, multi-line, or without `{reports}`. */
function stepRunIssues(key: string, run: string): string[] {
  const line = lineIssues({ [key]: run });
  if (line.length > 0) return line;
  return run.includes(REPORTS) ? [] : [`${key}: must write its SARIF logs into ${REPORTS}`];
}

/**
 * The issues of the admission paths at `key`: one git would not read as a file below the root, or
 * one the policy `init` writes does not protect, so a change to it would admit without a human.
 */
function admissionIssues(key: string, admission: readonly string[]): string[] {
  const paths = admission.filter(isRepoPath);
  const guarded = new Set(protectedFiles(paths, INITIAL_PROTECTED_PATHS).map(({ file }) => file));
  return admission.flatMap((path) => {
    if (!isRepoPath(path)) {
      return [
        `${key}: ${JSON.stringify(path)} is not a path below the repository root (letters, digits, . _ - + @ between slashes; no . or .. segment, no leading / or -)`,
      ];
    }
    return guarded.has(path)
      ? []
      : [
          `${key}: ${JSON.stringify(path)} is not protected by the policy init writes: add a pattern for it to INITIAL_PROTECTED_PATHS`,
        ];
  });
}

/** The issues of the step at `key`, whose `id` must not be among `ids`. */
function stepIssues(step: SarifStep, key: string, ids: ReadonlySet<string>): string[] {
  const { id, run, phase, admission } = step;
  const phases: readonly string[] = SARIF_PHASES;
  return [
    ...stepIdIssues(`${key}.id`, id, ids),
    ...stepRunIssues(`${key}.run`, run),
    ...(phases.includes(phase)
      ? []
      : [`${key}.phase: expected static or exec, not ${JSON.stringify(phase)}`]),
    ...admissionIssues(`${key}.admission`, admission),
  ];
}

/** `sarifSteps` once each line of `lines` and every step is one the planner can run; refuses others. */
function checkedSteps({ cli, eslint, sarifSteps = [] }: RatchetCommandLines): readonly SarifStep[] {
  refuse(lineIssues({ cli, ...(eslint === undefined ? {} : { eslint }) }));
  const ids = new Set<string>();
  const issues = sarifSteps.flatMap((step, index) => {
    const found = stepIssues(step, `sarifSteps.${String(index)}`, ids);
    ids.add(step.id);
    return found;
  });
  const none = eslint === undefined && sarifSteps.length === 0;
  refuse(none ? ["sarifSteps: without eslint, give at least one step"] : issues);
  return sarifSteps;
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
  const admission = `--admit-new-rules-if-changed ${admissionPaths(steps).join(" ")}`;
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
function ratchetEdit(cli: string, eslint: string, typescript: boolean): string {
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

/**
 * The `fix` of a ratchet row over ESLint (when `eslint`) and `steps`: what to repair when a tool
 * did not run, and the three baseline commands of `commands`.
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
          `a SARIF step (${ids}) failed or wrote no log into its .aletha/.cache/ratchet-<id>/, which the ratchet names as a missing file: run it alone, install its tool and repair its config`,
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
  const { cli, eslint, typescript, sarifSteps = [] } = input;
  if (eslint === undefined && sarifSteps.length === 0) return [];
  const commands = ratchetCommands(input);
  const { check, checkExec } = commands;
  const ofPhase = (phase: SarifStep["phase"]) => sarifSteps.filter((step) => step.phase === phase);
  const edit = eslint === undefined ? {} : { edit: ratchetEdit(cli, eslint, typescript) };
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
 * code), the ratchet's rows (`ratchetRows`: `ratchet-exec` with an `exec` step, `ratchet` with
 * `eslint` or a `static` step), then the built-ins `skills`, `corrections`, `feature-map` and
 * `map-drift`. Only the `ratchet` row with ESLint has an `edit` command: a package script and a
 * build tool take no file list, and a built-in has none. No `budgetSeconds` and no `stop`: the
 * product's defaults apply. Throws an `InitGateError` for a blank or multi-line `scripts.run`,
 * `cli` or `eslint`, for a SARIF step `ratchetCommands` refuses, and for a build row whose `id` or
 * `run` is blank or more than one line, or whose `id` is not kebab-case or repeats another row's.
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
