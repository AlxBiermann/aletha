import { z } from "zod";
import { CORRECTIONS_PATH } from "./correction.ts";
import { gateGroupSchema } from "./gate-group.ts";
import type { GateGroup } from "./gate-group.ts";
import { matchingFiles } from "./policy-paths.ts";
import { stopConfigSchema } from "./stop-guard.ts";

/** Where `aletha gate run` looks for its config, relative to the working directory. */
export const GATE_CONFIG_PATH = ".aletha/gate.json";

/** The whole run's time budget when the config sets no `budgetSeconds` (PRD: stop gate ≤ 2 min). */
export const DEFAULT_BUDGET_SECONDS = 120;

/** The placeholder in a check's `changed` command that receives the matching changed files. */
const FILES_PLACEHOLDER = "{files}";

/**
 * The ref `--changed` measures from and `aletha/map-drift` compares with when neither `--base`,
 * the check's `base` nor the judge's policy (`base`) names one; a full ref, so no tag shadows it
 * (Stage 0's `BASE_REF`).
 */
export const DEFAULT_BASE = "refs/remotes/origin/main";

/** Non-blank text without a NUL byte, which no shell command or report line can carry. */
const text = z
  .string()
  .regex(/\S/, "must not be blank")
  .regex(/^[^\0]*$/, "must not contain a NUL byte");

/** A command that receives files: `text` with the placeholder `{files}` (`changed`, `edit`). */
const withFilesPlaceholder = text.refine((command) => command.includes(FILES_PLACEHOLDER), {
  message: `must contain the placeholder ${FILES_PLACEHOLDER}`,
});

/** A path glob with the grammar of `agentPaths` (`policy.ts`): only `*`, `?` and `**`. */
const glob = z
  .string()
  .min(1)
  .regex(
    /^[^{}[\]!]*$/,
    "unsupported glob syntax ({, }, [, ] or !); only *, ? and ** are supported",
  );

/**
 * The phases of a check, in the order of Stage 0's former runner (removed in #404). `static`: reads
 * the judged tree as data and runs none of its code. `exec`: runs the judged tree's code (tests).
 * A CI job that judges a PR runs only the `static` phase; `aletha gate run --phase` selects one.
 */
export const GATE_PHASES = ["static", "exec"] as const;

export type GatePhase = (typeof GATE_PHASES)[number];

export function isGatePhase(value: string): value is GatePhase {
  return (GATE_PHASES as readonly string[]).includes(value);
}

/**
 * Isolation levels of a Delos run, weakest first: `minIsolation` (the option of the built-in
 * `aletha/delos-receipt`, the `--min-isolation` of `aletha receipt check`) admits its own level
 * and those after. Here rather than in `delos-receipt.ts`, which imports this module.
 */
export const ISOLATIONS = ["none", "process", "container", "gvisor", "microvm"] as const;
export type Isolation = (typeof ISOLATIONS)[number];

/** A check that runs a shell command. */
export interface RunCheck {
  readonly id: string;
  readonly run: string;
  readonly fix?: string | undefined;
  /** The shell command `aletha gate run --fix` runs before the checks to repair what this one reports. */
  readonly autofix?: string | undefined;
  readonly files?: readonly string[] | undefined;
  readonly changed?: string | undefined;
  /** What `gate run --edited` runs over the edited files; `{files}` receives them. */
  readonly edit?: string | undefined;
  /** Absent means `exec`; read it through `checkPhase`. */
  readonly phase?: GatePhase | undefined;
  /** The published result the check counts for; only on a static check. */
  readonly group?: GateGroup | undefined;
}

/** A check that runs a built-in command of the running CLI (`use`). */
export interface BuiltinCheck {
  readonly id: string;
  readonly use: BuiltinName;
  readonly fix?: string | undefined;
  readonly dir?: string | undefined;
  readonly base?: string | undefined;
  /** `aletha/delos-receipt`: the weakest isolation of the run its receipt check admits. */
  readonly minIsolation?: Isolation | undefined;
  /** The published result the check counts for. */
  readonly group?: GateGroup | undefined;
}

export type GateCheck = RunCheck | BuiltinCheck;

/**
 * The phase `check` runs in: `static` for a built-in (it runs only the CLI that runs the gate, and
 * git); a run check's `phase`, else `exec`. Fail safe: a check nobody classified counts as running
 * the judged tree's code, so it never runs in a static (judging) job. A forgotten `phase` can drop
 * a check from that job, but can never make the job execute the code it judges.
 */
export function checkPhase(check: GateCheck): GatePhase {
  return "use" in check ? "static" : (check.phase ?? "exec");
}

/** Whether `check` runs in a `gate run --edited` run: a run check with an `edit` command. */
export function hasEdit(check: GateCheck): boolean {
  return !("use" in check) && check.edit !== undefined;
}

/** What the runner needs to judge a built-in: the CLI arguments, its result line, its fix. */
interface Builtin {
  /**
   * The arguments after the CLI entry; `base` is the drift base the run resolved, `stateRoot` the
   * folder holding the Aletha files when it is not the judged tree (local mode), else undefined.
   */
  readonly args: (
    check: BuiltinCheck,
    base: string,
    stateRoot: string | undefined,
  ) => readonly string[];
  /** Printed on success; exit 0 without it is red (fail closed, as the former `bundleCheck`). */
  readonly resultLine: RegExp;
  /** The fix of Stage 0's former check for the same command, used when the check has none. */
  readonly fix: string;
  /**
   * Lines the command prints for a reader of it alone (its own count or fix line) that a red
   * report leaves out: the report's `✖`, `fix:` and `gate:` lines say the same.
   */
  readonly omit?: RegExp;
}

/**
 * The built-in checks by `use` name: the commands, result lines and fix texts of Stage 0's former
 * `feature-map`, `map-drift`, `corrections`, `skills` and `evidence` checks (they left Stage 0 in
 * #392, #593, #599 and #403; its runner went in #404); `codeowners` fixes with the product's own
 * regeneration command. Each reads the tree it runs in (the judged tree): `correct check` gets
 * that tree's queue as `--file`
 * rather than the one at the git root around it, `skills lint` gets that tree as `--root`, so a
 * judged plain folder inside another repository has its own skills linted (#559), and
 * `gate codeowners` reads that tree's `CODEOWNERS` and `.aletha/policy.json`, as Stage 0's former
 * `codeowners` check did. In local mode (a `stateRoot` apart from the judged tree) `map lint`,
 * `correct check` and `skills lint` read the state root's maps, queue and skills instead; their
 * command lines without one are unchanged.
 */
const BUILTINS = {
  "aletha/map-lint": {
    args: (check, _base, stateRoot) => [
      "map",
      "lint",
      ...(stateRoot === undefined ? [] : ["--root", stateRoot]),
      ...(check.dir === undefined ? [] : [check.dir]),
    ],
    resultLine: /^map lint ok: [1-9]\d* file\(s\)$/m,
    fix: "repair what each finding names in the map file: frontmatter (covers, last_verified, status), the four H2 sections in order, no placeholders; format: .agents/skills/verify-aletha/features/README.md",
  },
  "aletha/map-drift": {
    args: (_check, base) => ["map", "drift", "--base", base],
    resultLine: /^map drift ok: [1-9]\d* map file\(s\), /m,
    fix: "update each named map file, drive the feature again (verify-aletha skill), set last_verified; commit the map with the change",
  },
  "aletha/corrections": {
    args: (_check, _base, stateRoot) => [
      "correct",
      "check",
      "--file",
      stateRoot === undefined ? CORRECTIONS_PATH : `${stateRoot}/${CORRECTIONS_PATH}`,
    ],
    resultLine: /^corrections ok: [0-9]+ line\(s\)$/m,
    fix: "line format: see the `correct` skill",
  },
  // Judges the enforcement table of the tree it runs in, as data: its AGENTS.md, queue, gate
  // config, workflows and hook files; nothing they name runs (L-3).
  "aletha/rule-table": {
    args: () => ["correct", "table", "--check", "--root", "."],
    resultLine: /^rule table ok: [0-9]+ rule\(s\) in AGENTS\.md, /m,
    fix: "aletha correct table --write",
    omit: /^fix: aletha correct table --write$/,
  },
  "aletha/skills": {
    // In local mode without `--root`: `skills lint` then lints the state root's skills and shows
    // their absolute paths (#927); `--root .` would lint the judged tree's.
    args: (_check, _base, stateRoot) =>
      stateRoot === undefined ? ["skills", "lint", "--root", "."] : ["skills", "lint"],
    resultLine: /^skills ok: /m,
    fix: "correct the SKILL.md frontmatter",
    omit: /^skills lint: [0-9]+ finding\(s\) in [0-9]+ skill\(s\)$/,
  },
  "aletha/codeowners": {
    args: () => ["gate", "codeowners", "--check", ".github/CODEOWNERS"],
    resultLine: /^codeowners ok: \.github\/CODEOWNERS$/m,
    fix: "aletha gate codeowners --policy .aletha/policy.json > .github/CODEOWNERS",
    omit: /^ {2}fix: aletha gate codeowners /,
  },
  // Judges the bundle of the ticket branch checked out around the tree it runs in, as data: no
  // proof runs (Stage 0's `evidence` check without this repository's own proof rules).
  "aletha/evidence": {
    args: () => ["evidence", "check"],
    resultLine: /^evidence ok: /m,
    fix: 'aletha evidence run <P-id> "<claim>" -- <command>, or aletha evidence rerun',
  },
  "aletha/review": {
    args: () => ["review", "check"],
    resultLine: /^review ok: /m,
    fix: "follow the review-task skill, then run aletha review check",
  },
  // Judges the Delos receipt of the ticket branch checked out around the tree it runs in (#585),
  // as data: it reads the receipt and bundle files and asks git for the base's policy and keys.
  "aletha/delos-receipt": {
    args: (check) => ["receipt", "check", "--min-isolation", check.minIsolation ?? "none"],
    resultLine: /^receipt ok: /m,
    fix: "follow the fix in the receipt line above; for a new receipt run delos run or MCP verify_run, then commit .delos/receipts/<N>.*",
  },
} satisfies Record<string, Builtin>;

export type BuiltinName = keyof typeof BUILTINS;

/** The `use` names, sorted, as a refusal lists them. */
const BUILTIN_NAMES: readonly string[] = Object.keys(BUILTINS).sort();

function isBuiltin(name: string): name is BuiltinName {
  return Object.hasOwn(BUILTINS, name);
}

/** A check as the schema reads it, before `toCheck` tells a run check from a built-in. */
interface ParsedCheck {
  id: string;
  run?: string | undefined;
  use?: string | undefined;
  fix?: string | undefined;
  autofix?: string | undefined;
  files?: string[] | undefined;
  changed?: string | undefined;
  edit?: string | undefined;
  dir?: string | undefined;
  base?: string | undefined;
  minIsolation?: Isolation | undefined;
  phase?: GatePhase | undefined;
  group?: GateGroup | undefined;
}

/** The option keys a built-in takes, each allowed with that `use` only. */
const OPTION_OF = {
  dir: "aletha/map-lint",
  base: "aletha/map-drift",
  minIsolation: "aletha/delos-receipt",
} as const satisfies Record<string, BuiltinName>;

/** `[key, message]` for each option key `check` carries without the built-in that takes it. */
function optionIssues(check: ParsedCheck): [string, string][] {
  return (Object.keys(OPTION_OF) as (keyof typeof OPTION_OF)[])
    .filter((key) => check[key] !== undefined && check.use !== OPTION_OF[key])
    .map((key) => [key, `only with use ${OPTION_OF[key]}`]);
}

/** `[key, message]` for each problem of a check with `use`. */
function useIssues(check: ParsedCheck, use: string): [string, string][] {
  const issues: [string, string][] = [];
  if (check.run !== undefined) issues.push(["use", "not allowed together with run"]);
  if (check.phase !== undefined)
    issues.push(["phase", "not allowed with use; a built-in is static"]);
  if (!isBuiltin(use)) {
    issues.push(["use", `unknown built-in check "${use}"; known: ${BUILTIN_NAMES.join(", ")}`]);
  }
  for (const key of ["files", "changed"] as const) {
    if (check[key] === undefined) continue;
    issues.push([key, "not allowed with use; a built-in check runs in full under --changed"]);
  }
  if (check.edit !== undefined) {
    issues.push(["edit", "not allowed with use; a built-in check has no edit command"]);
  }
  if (check.autofix !== undefined) {
    issues.push(["autofix", "not allowed with use; only a run check has an autofix command"]);
  }
  return issues;
}

/**
 * Why a `run` check in the `exec` phase takes no `group`: the groups are judged in the job whose
 * results file the publishing job turns into check runs, and that job runs only static checks.
 */
const GROUP_ON_EXEC =
  "only on a static check; the job that publishes the groups never runs the judged tree's code";

/** `[key, message]` for each cross-key problem of `check`: exactly one of run and use, options. */
function checkIssues(check: ParsedCheck): [string, string][] {
  if (check.use !== undefined) return [...useIssues(check, check.use), ...optionIssues(check)];
  const issues = optionIssues(check);
  if (check.run === undefined)
    issues.unshift(["run", "required unless use names a built-in check"]);
  if (check.changed !== undefined && check.files === undefined) {
    issues.push(["files", "required with changed"]);
  }
  if (check.group !== undefined && check.phase !== "static") {
    issues.push(["group", GROUP_ON_EXEC]);
  }
  return issues;
}

/** A valid parsed check as a `RunCheck` or a `BuiltinCheck`. */
function toCheck(parsed: ParsedCheck): GateCheck {
  const { run, use, autofix, files, changed, edit, dir, base, minIsolation, phase, ...common } =
    parsed;
  if (use !== undefined && isBuiltin(use)) return { ...common, use, dir, base, minIsolation };
  // `run` is set here: checkIssues refused a check with neither, and zod skips this on issues.
  return { ...common, run: run ?? "", autofix, files, changed, edit, phase };
}

/** A built-in check's option: an argument of the CLI command, so never one that reads as a flag. */
const option = text.regex(/^[^-]/, "must not start with -");

/** A check's `id`: kebab-case. The planner of the first gate (`init-gate.ts`) refuses by it too. */
export const CHECK_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const CHECK_ID_MESSAGE = "expected a kebab-case id (a-z, 0-9, -)";

const checkSchema = z
  .strictObject({
    id: z.string().regex(CHECK_ID, CHECK_ID_MESSAGE),
    run: text.optional(),
    // A built-in check of the running CLI instead of `run` (`BUILTINS`).
    use: z.string().optional(),
    fix: text.optional(),
    // The shell command `gate run --fix` runs before the checks to repair what this one reports.
    autofix: text.optional(),
    // Repo-relative globs of the files the check applies to; `--changed` skips it when none changed.
    files: z.array(glob).min(1, "must list at least one glob").optional(),
    // What `--changed` runs instead of `run` when files match; `{files}` receives them.
    changed: withFilesPlaceholder.optional(),
    // What `--edited` runs over the edited files its `files` globs match (all without `files`).
    edit: withFilesPlaceholder.optional(),
    // `aletha/map-lint`: the `[dir]` of `aletha map lint`.
    dir: option.optional(),
    // `aletha/map-drift`: the `--base` of `aletha map drift`.
    base: option.optional(),
    // `aletha/delos-receipt`: the `--min-isolation` of `aletha receipt check`.
    minIsolation: z
      .enum(ISOLATIONS, { error: `must be one of ${ISOLATIONS.join(", ")}` })
      .optional(),
    // Whether a `run` check only reads the tree (`static`) or runs its code (`exec`, the default).
    phase: z.enum(GATE_PHASES, { error: `must be one of ${GATE_PHASES.join(", ")}` }).optional(),
    // The published result (`aletha/<group>`) the check counts for; only on a static check.
    group: gateGroupSchema.optional(),
  })
  .superRefine((check, ctx) => {
    for (const [key, message] of checkIssues(check)) {
      ctx.addIssue({ code: "custom", path: [key], message });
    }
  })
  .transform(toCheck);

/**
 * The problems of `stop.skip` against the config's check ids `ids`, as `[path, message]`: an id
 * that is no check, an id named twice, and a list that leaves the stop gate no check.
 */
function skipIssues(
  ids: readonly string[],
  skip: readonly string[],
): [(string | number)[], string][] {
  const issues: [(string | number)[], string][] = [];
  skip.forEach((id, index) => {
    const path = ["stop", "skip", index];
    if (!ids.includes(id)) issues.push([path, `no check has the id "${id}"`]);
    else if (skip.indexOf(id) !== index) issues.push([path, `"${id}" is named twice`]);
  });
  if (ids.every((id) => skip.includes(id))) {
    issues.push([["stop", "skip"], "must leave the stop gate at least one check"]);
  }
  return issues;
}

/**
 * Schema of `.aletha/gate.json`, schema version 1: the checks `aletha gate run` runs, and what
 * `aletha hook stop` says, how many rounds it gives after a red gate and which checks it leaves
 * out (`stop`, `stop-guard.ts`; ignored by `gate run`).
 */
const gateConfigSchema = z
  .strictObject({
    schema: z.literal(1),
    budgetSeconds: z
      .number()
      .int("must be a whole number of seconds")
      .positive("must be at least 1")
      .optional(),
    checks: z.array(checkSchema).min(1, "must list at least one check"),
    stop: stopConfigSchema.optional(),
  })
  .superRefine((config, ctx) => {
    const firstIndex = new Map<string, number>();
    config.checks.forEach(({ id }, index) => {
      const earlier = firstIndex.get(id);
      if (earlier === undefined) {
        firstIndex.set(id, index);
        return;
      }
      const message = `duplicate id "${id}", also checks.${String(earlier)}.id`;
      ctx.addIssue({ code: "custom", path: ["checks", index, "id"], message });
    });
    const skip = config.stop?.skip;
    if (skip === undefined) return;
    for (const [path, message] of skipIssues(
      config.checks.map(({ id }) => id),
      skip,
    )) {
      ctx.addIssue({ code: "custom", path, message });
    }
  });

export type GateConfig = z.infer<typeof gateConfigSchema>;

/** Invalid gate config; `issues` holds one `<dotted.key.path>: <message>` line per problem. */
export class GateConfigError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(issues.join("\n"));
    this.name = "GateConfigError";
    this.issues = issues;
  }
}

/** Validates parsed JSON against the gate config schema; throws a `GateConfigError` naming each key path. */
export function parseGateConfig(input: unknown): GateConfig {
  const result = gateConfigSchema.safeParse(input);
  if (result.success) return result.data;
  throw new GateConfigError(
    result.error.issues.map(
      (issue) =>
        `${issue.path.length === 0 ? "(root)" : issue.path.map(String).join(".")}: ${issue.message}`,
    ),
  );
}

/**
 * A built-in's result line, the reason a run that exited 0 without it is red, and the lines of
 * its own output a red report leaves out (the command's count or fix line).
 */
export interface ResultLine {
  readonly line: RegExp;
  readonly missing: string;
  readonly omit?: RegExp | undefined;
}

/**
 * What the runner does with a check: run a shell command, or skip it for `reason`. A built-in's
 * plan also carries its fix (the check's own or the built-in's) and its result line.
 */
export type CheckPlan =
  | { readonly command: string; readonly fix?: string; readonly expect?: ResultLine }
  | { readonly skip: string };

/** What a run tells `planCheck`. */
export interface PlanContext {
  /** The changed files of a `--changed` run; absent without `--changed`. */
  readonly changedFiles?: readonly string[] | undefined;
  /** The edited files of a `--edited` run, repo-relative; absent without `--edited`. */
  readonly editedFiles?: readonly string[] | undefined;
  /** The command line that starts the running CLI (`[process.execPath, entry]`); built-ins need it. */
  readonly cli?: readonly string[] | undefined;
  /** The run's `--base`, which overrides an `aletha/map-drift` check's `base`. */
  readonly base?: string | undefined;
  /**
   * The judge's policy `base`, the drift base when neither `base` nor the check's names one;
   * absent: `DEFAULT_BASE`.
   */
  readonly defaultBase?: string | undefined;
  /**
   * The absolute path of the folder holding the Aletha files when it is not the judged tree: the
   * local folder of a local-mode run. The built-ins `map-lint`, `corrections` and `skills` read
   * it; absent: they read the judged tree, as their command lines always did.
   */
  readonly stateRoot?: string | undefined;
}

/** A word as one `/bin/sh` word: single-quoted, a `'` inside written `'\''`. */
function shellQuote(word: string): string {
  return `'${word.replaceAll("'", "'\\''")}'`;
}

/** A file name as one `/bin/sh` word, prefixed `./` when it starts with `-`, so it reads as no option. */
function shellQuoteFile(file: string): string {
  return shellQuote(file.startsWith("-") ? `./${file}` : file);
}

/**
 * The plan of a built-in: the running CLI (`cli`) with the built-in's arguments, shell-quoted; it
 * runs in full whatever changed. The drift base is `base` (`--base`), else the check's, else
 * `defaultBase` (the judge's policy), else `DEFAULT_BASE`; `stateRoot` (local mode) is where the
 * built-ins that read Aletha files read them.
 */
function planBuiltin(check: BuiltinCheck, context: PlanContext): CheckPlan {
  const { cli, base, defaultBase, stateRoot } = context;
  if (cli === undefined || cli.length === 0) {
    throw new TypeError(`planCheck: built-in check ${check.id} needs context.cli`);
  }
  const builtin: Builtin = BUILTINS[check.use];
  const args = builtin.args(check, base ?? check.base ?? defaultBase ?? DEFAULT_BASE, stateRoot);
  const name = `aletha ${args.slice(0, 2).join(" ")}`;
  const missing = `${name} exited 0 without its result line (${builtin.resultLine.source})`;
  return {
    command: [...cli, ...args].map(shellQuote).join(" "),
    fix: check.fix ?? builtin.fix,
    expect: { line: builtin.resultLine, missing, omit: builtin.omit },
  };
}

/**
 * Longest command with `{files}` filled in, in UTF-8 bytes: the runner hands it to `/bin/sh -c`
 * as one argument, and Linux refuses an argument over 128 KiB (`E2BIG`).
 */
const MAX_FILES_COMMAND_BYTES = 64 * 1024;

/**
 * `template` with every `{files}` replaced by `files`, sorted and shell-quoted; null when the
 * result would exceed `MAX_FILES_COMMAND_BYTES`.
 */
function withFiles(template: string, files: readonly string[]): string | null {
  const words = [...files].sort().map(shellQuoteFile).join(" ");
  // A replacer function, so `$&` or `$'` in a file name stays literal.
  const command = template.replaceAll(FILES_PLACEHOLDER, () => words);
  return new TextEncoder().encode(command).length > MAX_FILES_COMMAND_BYTES ? null : command;
}

/**
 * The plan of `check` in a `--edited` run: its `edit` with `{files}` replaced by the edited files
 * its `files` globs match (every edited file without `files`); a skip when none is left, when the
 * command would exceed 64 KiB, or when the check has no `edit` (a built-in never has one).
 */
function planEdit(check: GateCheck, editedFiles: readonly string[]): CheckPlan {
  if ("use" in check || check.edit === undefined) return { skip: "no edit command" };
  const files = check.files === undefined ? editedFiles : matchingFiles(editedFiles, check.files);
  if (files.length === 0) return { skip: "no edited files" };
  const command = withFiles(check.edit, files);
  return command === null ? { skip: "edited files too long" } : { command };
}

/**
 * The command for `check`. In a `--edited` run (`editedFiles`): `planEdit`. A built-in (`use`):
 * the running CLI with its arguments, always. Otherwise, without `changedFiles` (no `--changed`),
 * or for a check without `files`: its `run`. Else the changed files its `files` globs match
 * decide: none → skip; some → `changed` with every `{files}` replaced by them, sorted and
 * shell-quoted, or `run` when the check has no `changed` or the result would exceed 64 KiB.
 */
export function planCheck(check: GateCheck, context: PlanContext = {}): CheckPlan {
  if (context.editedFiles !== undefined) return planEdit(check, context.editedFiles);
  if ("use" in check) return planBuiltin(check, context);
  const { changedFiles } = context;
  if (changedFiles === undefined || check.files === undefined) return { command: check.run };
  const files = matchingFiles(changedFiles, check.files);
  if (files.length === 0) return { skip: "no changed files" };
  if (check.changed === undefined) return { command: check.run };
  return { command: withFiles(check.changed, files) ?? check.run };
}
