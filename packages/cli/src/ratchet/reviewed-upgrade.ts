import { lstatSync } from "node:fs";
import {
  DEFAULT_BASE,
  LINT_CONFIG_PATHS,
  admitsPath,
  compareCounts,
  onOneLine,
  serializeBaseline,
} from "@aletha/core";
import type { Baseline, CountChange, LintReport } from "@aletha/core";
import { baseAdmission } from "./admit-if-changed.ts";
import type { BaseRef } from "./base.ts";
import { DEFAULT_BASELINE_PATH, compareWithBase } from "./base.ts";
import { RatchetFailure, errorText } from "./failure.ts";
import { reviewedBase, reviewedTransition } from "./upgrade-git.ts";
import { sizeChanges } from "./values.ts";

interface ReviewedUsage {
  readonly base?: string | undefined;
  readonly baseline: string;
  readonly admit: boolean;
  readonly admitIfChanged?: readonly string[] | undefined;
}

interface Snapshots {
  readonly static: LintReport | undefined;
  readonly exec: LintReport | undefined;
}

function refuse(message: string): never {
  throw new RatchetFailure([`ratchet check --reviewed-upgrade: ${message}`]);
}

/** The conditional option's own usage check enforces all its admission conflicts. */
export function refuseReviewedUsage(run: ReviewedUsage): void {
  if (run.base !== DEFAULT_BASE || run.admitIfChanged === undefined) {
    refuse(`requires --base ${DEFAULT_BASE} and --admit-new-rules-if-changed <paths...>`);
  }
  requireReviewedPath(run.baseline, refuse);
}

/** Ordinary checks can bootstrap a missing baseline, but must never read through a link. */
export function requireReviewedPath(baseline: string, fail: (message: string) => never): void {
  if (baseline !== DEFAULT_BASELINE_PATH) fail(`use the default ${DEFAULT_BASELINE_PATH}`);
  for (const path of [".aletha", baseline]) {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (stat && (path === baseline ? !stat.isFile() : !stat.isDirectory())) {
      fail(`expected the regular tracked ${DEFAULT_BASELINE_PATH}, without symlinks`);
    }
  }
}

function checkPaths(changes: readonly { path: string }[], paths: readonly string[]): void {
  for (const { path } of changes) {
    const preset = paths.includes(".aletha/ratchet") && LINT_CONFIG_PATHS.includes(path);
    if (!paths.some((listed) => admitsPath(listed, path)) && !preset) {
      refuse(`${path} is not in this row's --admit-new-rules-if-changed list`);
    }
  }
}

/** Never compare a subset with the joint allowance. A reduction is also a stale snapshot. */
function checkPhase(proposal: Snapshots, mode: string, linted: LintReport): void {
  const phases = mode.split("+");
  for (const phase of ["static", "exec"] as const) {
    if (phases.includes(phase) !== (proposal[phase] !== undefined)) {
      refuse(`configured phases (${mode}) must match the proposal exactly; check ${phase}`);
    }
  }
  const phase = phases[0] === "static" ? "static" : "exec";
  const expected = proposal[phase] ?? refuse(`missing ${phase} snapshot`);
  const mismatch = reportMismatch(linted, expected);
  if (mismatch !== null) {
    refuse(
      `${phase} reports differ from approval at ${mismatch}; rerun every ${phase} tool with the reviewed pins`,
    );
  }
}

/** The check compares a single phase, the writer the entire reviewed union. */
export function reportMismatch(linted: LintReport, expected: Pick<Baseline, "counts" | "values">) {
  const counts = compareCounts(linted.counts, expected.counts);
  const values = sizeChanges(linted.values, expected.values);
  const mismatch = counts.grown[0] ?? counts.shrunk[0] ?? values.grown[0] ?? values.shrunk[0];
  return mismatch === undefined ? null : `${onOneLine(mismatch.file)}: ${onOneLine(mismatch.rule)}`;
}

export function reviewedLines(
  commit: string,
  reason: string,
  additions: readonly (CountChange & { measurements: readonly number[] })[],
) {
  const lines = [`ratchet base: reviewed upgrade at ${commit}: ${onOneLine(reason)}`];
  for (const { file, rule, allowed, current, measurements } of additions) {
    const extra =
      measurements.length === 0 ? "" : `; added measurements: ${measurements.join(", ")}`;
    lines.push(
      `ratchet base: admitted ${onOneLine(file)}: ${onOneLine(rule)} ${String(allowed)} → ${String(current)}${extra}`,
    );
  }
  return lines;
}

/** Use the ordinary base judge unless consuming the proposal. Its own edits never admit rules. */
function ordinary(run: ReviewedUsage, branch: Baseline, base: BaseRef) {
  const { admission, lines } = baseAdmission(run, base, null);
  const report = compareWithBase(run.baseline, branch, base, admission);
  return { failed: report.failed, reviewed: false, lines: [...lines, ...report.lines] };
}

export function checkReviewed(
  run: ReviewedUsage,
  branch: Baseline & { readonly text: string },
  linted: LintReport,
  mode: string,
) {
  try {
    const base = reviewedBase();
    const transition = reviewedTransition(base.commit);
    if (transition === null) return ordinary(run, branch, base);
    const { proposal, replacement } = transition;
    checkPaths(proposal.changes, run.admitIfChanged ?? []);
    const { counts, cleared, values } = proposal.target;
    if (replacement !== branch.text || replacement !== serializeBaseline(counts, cleared, values)) {
      refuse(
        `commit the exact reviewed ${run.baseline}, including measured values and cleared rules`,
      );
    }
    checkPhase(proposal, mode, linted);
    const lines = reviewedLines(base.commit, proposal.reason, proposal.additions);
    lines.push(`ratchet base ok: ${DEFAULT_BASELINE_PATH} matches the reviewed target`);
    return { failed: false, reviewed: true, lines };
  } catch (error) {
    if (error instanceof RatchetFailure) throw error;
    refuse(
      `invalid upgrade: ${onOneLine(errorText(error))}; check the protected proposal and policy`,
    );
  }
}
