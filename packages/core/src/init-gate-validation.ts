import { CHECK_ID, CHECK_ID_MESSAGE } from "./gate-config.ts";
import { REPORTS, phaseAndAdmissionIssues } from "./init-sarif-step.ts";
import type { SarifStep } from "./init-sarif-step.ts";

/** How the target repository runs things; each a command line: one line, not blank. */
export interface RatchetCommandLines {
  /** The Aletha CLI, for example `pnpm exec aletha`. */
  readonly cli: string;
  /** The repository's ESLint, for example `pnpm exec eslint`; optional with a SARIF step. */
  readonly eslint?: string;
  /** The linters that write SARIF, in this order after ESLint; none when absent. */
  readonly sarifSteps?: readonly SarifStep[];
}

/**
 * A build tool's row of the planned gate, run in phase `exec`: each value one line, not blank. A
 * configured tool's row (`config-rows.ts`) has a `fix` too.
 */
export interface InitialBuildCheck {
  readonly id: string;
  readonly run: string;
  readonly fix?: string;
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
export function lineIssues(lines: Readonly<Record<string, string>>): string[] {
  return Object.entries(lines).flatMap(([key, value]) => {
    if (value.trim() === "") return [`${key}: must not be blank`];
    if (LINE_BREAK.test(value) || value.includes("\0")) return [`${key}: must be one line`];
    return [];
  });
}

export function refuse(issues: readonly string[]): void {
  if (issues.length > 0) throw new InitGateError(issues);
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

/** The issues of the step at `key`, whose `id` must not be among `ids`. */
function stepIssues(step: SarifStep, key: string, ids: ReadonlySet<string>): string[] {
  return [
    ...stepIdIssues(`${key}.id`, step.id, ids),
    ...stepRunIssues(`${key}.run`, step.run),
    ...phaseAndAdmissionIssues(step, key),
  ];
}

/** `sarifSteps` once each line of `lines` and every step is one the planner can run; refuses others. */
export function checkedSteps({
  cli,
  eslint,
  sarifSteps = [],
}: RatchetCommandLines): readonly SarifStep[] {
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

/** The issue of a one-line build row `id`: not kebab-case as the gate requires, or in `ids`. */
function idIssues(key: string, id: string, ids: ReadonlySet<string>): string[] {
  if (!CHECK_ID.test(id)) return [`${key}.id: ${CHECK_ID_MESSAGE}`];
  return ids.has(id) ? [`${key}.id: ${JSON.stringify(id)} repeats the id of another row`] : [];
}

/**
 * One issue per build row whose `id`, `run` or `fix` is blank or more than one line, whose `id` is
 * not kebab-case, or whose `id` repeats one of `taken` (the other rows' ids) or an earlier build
 * row's.
 */
export function buildCheckIssues(
  buildChecks: readonly InitialBuildCheck[],
  taken: readonly string[],
): string[] {
  const ids = new Set(taken);
  return buildChecks.flatMap(({ id, run, fix }, index) => {
    const key = `buildChecks.${String(index)}`;
    const trimmed = id.trim();
    const idLine = lineIssues({ [`${key}.id`]: id });
    const issues = idLine.length > 0 ? idLine : idIssues(key, trimmed, ids);
    ids.add(trimmed);
    const lines = { [`${key}.run`]: run, ...(fix === undefined ? {} : { [`${key}.fix`]: fix }) };
    return [...issues, ...lineIssues(lines)];
  });
}
