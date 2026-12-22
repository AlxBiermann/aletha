import type { OpenCheck, OpenPull, OpenRequired } from "./cockpit-snapshot.ts";
import { GATE_GROUPS, emptyGroupFix, gateGroupName } from "./gate-group.ts";
import type { GateGroup } from "./gate-group.ts";

// Whether the checks at a head carry a judgement on the evidence (K-3). Fail closed: what the base
// expects and did not run, and what ran and judged nothing, are gaps, never green.
// docs/architecture/cockpit-pages.md, "Review queue".

/** What the base says about the checks of its pull requests. */
export interface ExpectedChecks {
  readonly required: readonly OpenRequired[];
  /** The groups no row of the default branch's `.aletha/gate.json` is in: nothing judges them. */
  readonly emptyGroups: readonly GateGroup[];
}

/** `a`, `a, b` or `a, b and 3 more`. */
export function few(names: readonly string[]): string {
  const more = names.length - 2;
  return more > 1 ? `${names.slice(0, 2).join(", ")} and ${String(more)} more` : names.join(", ");
}

/** Conclusions that neither passed nor failed: they say nothing about the change. */
const SILENT: readonly OpenCheck["conclusion"][] = ["neutral", "skipped"];

const isRed = ({ conclusion }: OpenCheck) =>
  conclusion !== null && conclusion !== "success" && !SILENT.includes(conclusion);

/** `name (1 of 4 failed)` or `name (timed out)`. */
function redText({ name, conclusion, counts }: OpenCheck): string {
  const why =
    counts === null || counts.passed === counts.total
      ? String(conclusion).replaceAll("_", " ")
      : `${String(counts.total - counts.passed)} of ${String(counts.total)} failed`;
  return `${name} (${why})`;
}

/** The red checks at the head, each with why. */
export const redChecks = (checks: readonly OpenCheck[]): string[] =>
  checks.filter(isRed).map(redText);

const requiredOn = ({ base }: Pick<OpenPull, "base">, { required }: ExpectedChecks) =>
  required.find((entry) => entry.base === base) ?? { base, known: false, checks: [] };

const emptyNames = ({ emptyGroups }: ExpectedChecks): string[] => emptyGroups.map(gateGroupName);

/** How a group without a row reported, and how the repository repairs it; no pull request can. */
function emptyGroupGaps(checks: readonly OpenCheck[], { emptyGroups }: ExpectedChecks): string[] {
  return emptyGroups.map((group) => {
    const name = gateGroupName(group);
    const reported = checks.some((check) => check.name === name);
    return `${name} ${reported ? "judged nothing" : "did not run"}: no row of .aletha/gate.json on the default branch is in the group ${group}; ${emptyGroupFix(group)}`;
  });
}

/**
 * Why the checks at the head of `pull` do not carry a judgement. Expected are the three `aletha/*`
 * groups and every check the base requires. A skipped job nobody requires is no gap, since
 * workflows skip by design; a neutral one judged nothing.
 */
export function checkGaps(pull: Pick<OpenPull, "base" | "checks">, base: ExpectedChecks): string[] {
  const { known, checks: required } = requiredOn(pull, base);
  const empty = emptyNames(base);
  const expected = [...new Set([...GATE_GROUPS.map(gateGroupName), ...required])];
  const checks = pull.checks.filter(({ name }) => !empty.includes(name));
  const names = (wanted: (check: OpenCheck) => boolean) => [
    ...new Set(checks.filter(wanted).map(({ name }) => name)),
  ];
  const gaps: readonly (readonly [string, readonly string[]])[] = [
    ["red", redChecks(checks)],
    ["not finished", names(({ conclusion }) => conclusion === null)],
    [
      "judged nothing",
      names(
        ({ name, conclusion }) =>
          conclusion === "neutral" || (conclusion === "skipped" && expected.includes(name)),
      ),
    ],
    [
      "expected and did not run",
      expected.filter(
        (name) => !empty.includes(name) && !checks.some((check) => check.name === name),
      ),
    ],
  ];
  return [
    ...gaps.flatMap(([what, which]) => (which.length === 0 ? [] : [`${what}: ${few(which)}`])),
    ...emptyGroupGaps(pull.checks, base),
    ...(known
      ? []
      : [
          `GitHub did not show every check ${pull.base} requires, so one may be missing here: fetch with a token that may read the branch's rules`,
        ]),
  ];
}

/**
 * Whether a red check is the author's to repair: one the base requires or an `aletha/*` group. Any
 * other red one may be about who merges, not about the change. While GitHub does not say what is
 * required, every red one counts; a group without a row never does.
 */
export function redForAuthor(
  pull: Pick<OpenPull, "base" | "checks">,
  base: ExpectedChecks,
): boolean {
  const { known, checks: required } = requiredOn(pull, base);
  const own = [...GATE_GROUPS.map(gateGroupName), ...required];
  const empty = emptyNames(base);
  return pull.checks.some(
    (check) => isRed(check) && !empty.includes(check.name) && (!known || own.includes(check.name)),
  );
}
