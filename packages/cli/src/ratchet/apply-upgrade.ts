import { lstatSync, readFileSync } from "node:fs";
import { UPGRADE_MAX_BYTES, compareCounts, onOneLine, serializeBaseline } from "@aletha/core";
import type { Baseline } from "@aletha/core";
import { DEFAULT_BASELINE_PATH } from "./base.ts";
import { RatchetFailure, errorText } from "./failure.ts";
import { readLinted } from "./inputs.ts";
import type { RatchetInputs } from "./inputs.ts";
import { reportMismatch, requireReviewedPath, reviewedLines } from "./reviewed-upgrade.ts";
import { reviewedBase, reviewedTransition } from "./upgrade-git.ts";
import { sizeChanges } from "./values.ts";
import { writeBaseline } from "./write-baseline.ts";

function refuse(message: string): never {
  throw new RatchetFailure([`ratchet update --apply-upgrade: ${message}`]);
}

/** Refuse pipes and links before reading, including aliases realpath cannot detect. */
function freshReports(run: RatchetInputs) {
  const seen = new Set<string>();
  const paths = run.eslintJson === undefined ? run.sarif : [run.eslintJson, ...run.sarif];
  for (const path of paths) {
    const stat = lstatSync(path, { bigint: true });
    if (!stat.isFile()) refuse(`${onOneLine(path)}: expected a regular report without symlinks`);
    const id = `${String(stat.dev)}:${String(stat.ino)}`;
    if (seen.has(id)) refuse(`${onOneLine(path)} supplied twice; use a fresh report per tool`);
    seen.add(id);
  }
  const linted = readLinted(run);
  const first = linted.ruleLess[0];
  if (first !== undefined)
    refuse(`${onOneLine(first.file)}: no rule id: ${onOneLine(first.message)}`);
  return linted;
}

function reductions(base: Baseline, target: Baseline): string[] {
  const counts = compareCounts(target.counts, base.counts).shrunk;
  const values = sizeChanges(target.values, base.values).shrunk;
  return [
    ...counts.map(
      ({ file, rule, allowed, current }) =>
        `lowered: ${onOneLine(file)}: ${onOneLine(rule)} ${String(allowed)} → ${String(current)}`,
    ),
    ...values.map(
      ({ file, rule, allowed, current }) =>
        `lowered: ${onOneLine(file)}: ${onOneLine(rule)} value ${String(allowed)} → ${String(current)}`,
    ),
  ];
}

/** Match raw committed bytes, not just Git's view after checkout conversions. */
function install(original: string, replacement: string | null, text: string): string {
  const path = DEFAULT_BASELINE_PATH;
  if (replacement !== null && replacement !== text) {
    refuse(`committed ${path} differs from both the base and the reviewed target`);
  }
  if (Buffer.byteLength(text) > UPGRADE_MAX_BYTES)
    refuse(`reviewed ${path} exceeds the Git read limit`);
  const bytes = Buffer.from(replacement ?? original);
  const before = lstatSync(path, { bigint: true });
  const verify = () => {
    requireReviewedPath(path, refuse);
    const now = lstatSync(path, { bigint: true });
    if (
      now.dev !== before.dev ||
      now.ino !== before.ino ||
      now.ctimeNs !== before.ctimeNs ||
      !readFileSync(path).equals(bytes)
    ) {
      refuse(`${path} changed; restore the exact committed baseline`);
    }
  };
  verify();
  if (replacement !== null) return `${path} unchanged`;
  writeBaseline(path, text, { mode: Number(before.mode & 0o777n), verify });
  return `wrote ${path}`;
}

/** The trusted rows, not this manual writer, decide which paths and phases are enabled. */
export function applyUpgrade(run: RatchetInputs & { readonly baseline: string }): void {
  requireReviewedPath(run.baseline, refuse);
  const linted = freshReports(run);
  const { commit } = reviewedBase();
  const transition = reviewedTransition(commit);
  if (transition === null)
    refuse("expected an approved upgrade and its committed config edits and proposal deletion");
  const { proposal, base, original, replacement } = transition;
  const { target, reason, additions } = proposal;
  const mismatch = reportMismatch(linted, target);
  if (mismatch !== null) {
    refuse(
      `reports differ from approval at ${mismatch}; rerun all tools of every phase with the reviewed pins`,
    );
  }
  const text = serializeBaseline(target.counts, target.cleared, target.values);
  const lines = [...reviewedLines(commit, reason, additions), ...reductions(base, target)];
  try {
    const result = install(original, replacement, text);
    for (const line of lines) console.log(line);
    console.log(`ratchet update: ${result}`);
  } catch (error) {
    if (error instanceof RatchetFailure) throw error;
    refuse(onOneLine(errorText(error)));
  }
}
