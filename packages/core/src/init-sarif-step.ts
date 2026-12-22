/**
 * The SARIF steps of the ratchet `aletha init` plans (`init-gate.ts`): the shape a stack pack's
 * linter takes, the command that runs one into its report folder, and the checks of its phase and
 * admission paths. See docs/architecture/init-gate.md, "SARIF steps".
 */
import { INITIAL_PROTECTED_PATHS } from "./init-policy.ts";
import { matchingFiles, protectedFiles } from "./policy-paths.ts";

/** What a SARIF step's `run` writes its logs into; the planner puts the step's own folder there. */
export const REPORTS = "{reports}";

/** What `ratchet check --admit-new-rules-if-changed` takes before a glob; git's pathspec magic. */
export const ADMISSION_GLOB = ":(glob)";

const SARIF_PHASES = ["static", "exec"] as const;

/**
 * A linter of the ratchet that writes SARIF: `run` writes one or more `*.sarif` logs into the
 * folder `{reports}` stands for (with its trailing slash), exits 0 when the tool analysed the tree,
 * whatever it found, and non-zero when it did not (no pipe that drops the tool's exit); `phase` is
 * `static` when the tool runs no code of the repository, `exec` when it compiles or loads it;
 * `admission` lists the files whose change on a branch admits the tool's new rules (its config,
 * the file pinning its version), each protected by `INITIAL_PROTECTED_PATHS`; one with a `*` or
 * `?` is a glob and must be one of those patterns; `install`, when
 * given, says how the repository adds the tool, after "`<id>` with" (`\`uv add --dev ruff\``),
 * and the ratchet row's `fix` names it.
 */
export interface SarifStep {
  readonly id: string;
  readonly run: string;
  readonly phase: (typeof SARIF_PHASES)[number];
  readonly admission: readonly string[];
  readonly install?: string;
}

/** The folder a SARIF step's logs go to, deleted and created anew before each run of the step. */
export function reportsFolder(id: string): string {
  return `.aletha/.cache/ratchet-${id}`;
}

/**
 * `step`'s `run` with its folder (`reportsFolder`) for `{reports}`, in a subshell, so a `cd`, `||`
 * or `;` in it stays its own. The old folder goes first, so an earlier run's logs are never read;
 * a non-zero exit ends the command red.
 */
export function stepIntoReports({ id, run }: SarifStep): string {
  const folder = reportsFolder(id);
  return `rm -rf ${folder} && mkdir -p ${folder} && ( ${run.trim().replaceAll(REPORTS, `${folder}/`)} )`;
}

/** Whether git reads `path` as a file below the root: no empty, `.` or `..` segment, no leading `-`. */
function isRepoPath(path: string): boolean {
  const segments = path.split("/");
  return (
    !path.startsWith("-") && segments.every((s) => /^[\w.@+-]+$/.test(s) && !/^\.\.?$/.test(s))
  );
}

function isGlob(path: string): boolean {
  return /[*?]/.test(path);
}

/** An admission path as the `sh` command of a gate row names it: a glob marked and quoted. */
export function admissionArgument(path: string): string {
  return isGlob(path) ? `'${ADMISSION_GLOB}${path}'` : path;
}

/** Whether `listed`, a path or `:(glob)<pattern>` of `--admit-new-rules-if-changed`, names `file`. */
export function admitsPath(listed: string, file: string): boolean {
  if (!listed.startsWith(ADMISSION_GLOB)) return listed === file;
  return matchingFiles([file], [listed.slice(ADMISSION_GLOB.length)]).length > 0;
}

/**
 * The issues of the admission paths at `key`: one git would not read as a file below the root, or
 * one the policy `init` writes does not protect, so a change to it would admit without a human. A
 * glob passes only as a pattern of that policy, character for character: then everything it
 * matches is protected, without comparing two globs.
 */
function admissionIssues(key: string, admission: readonly string[]): string[] {
  const paths = admission.filter(isRepoPath);
  const guarded = new Set(protectedFiles(paths, INITIAL_PROTECTED_PATHS).map(({ file }) => file));
  return admission.flatMap((path) => {
    if (isGlob(path)) {
      return INITIAL_PROTECTED_PATHS.includes(path)
        ? []
        : [
            `${key}: the glob ${JSON.stringify(path)} is no pattern of the policy init writes: name one of INITIAL_PROTECTED_PATHS exactly`,
          ];
    }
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

/** The issues of the `phase` and `admission` of the step at `key`. */
export function phaseAndAdmissionIssues({ phase, admission }: SarifStep, key: string): string[] {
  const phases: readonly string[] = SARIF_PHASES;
  return [
    ...(phases.includes(phase)
      ? []
      : [`${key}.phase: expected static or exec, not ${JSON.stringify(phase)}`]),
    ...admissionIssues(`${key}.admission`, admission),
  ];
}
