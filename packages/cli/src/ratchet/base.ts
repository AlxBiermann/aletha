import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { isAbsolute, relative, sep } from "node:path";
import { compareCounts } from "@trellis/core";
import type { ViolationCounts } from "@trellis/core";
import { RatchetFailure, parseBaselineText } from "./failure.ts";

const FIX_BASE =
  "fix: the baseline only shrinks: restore these counts from the base and fix the violations " +
  "instead; raising the baseline is an owner decision";

/** Runs git in the working directory; `{ ok, stdout, stderr }`, or a refusal if git cannot run. */
function git(args: readonly string[]): { ok: boolean; stdout: string; stderr: string } {
  const result = spawnSync("git", args, { encoding: "utf8" });
  if (result.error) throw new RatchetFailure([`ratchet: cannot run git: ${result.error.message}`]);
  return { ok: result.status === 0, stdout: result.stdout, stderr: result.stderr.trim() };
}

/** `baselinePath` (an existing file) relative to the top level of the git repo, POSIX. */
function repoRelative(baselinePath: string): string {
  const top = git(["rev-parse", "--show-toplevel"]);
  if (!top.ok) throw new RatchetFailure([`ratchet: --base needs a git repository: ${top.stderr}`]);
  const rel = relative(realpathSync(top.stdout.trim()), realpathSync(baselinePath));
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new RatchetFailure([`ratchet: baseline ${baselinePath} lies outside the git repository`]);
  }
  return sep === "/" ? rel : rel.split(sep).join("/");
}

/** The commit `ref` names; a refusal when it names none. */
function resolveCommit(ref: string): string {
  // A ref starting with `-` would reach git as an option.
  const sha = ref.startsWith("-")
    ? null
    : git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  if (sha?.ok !== true) throw new RatchetFailure([`ratchet: base ref ${ref} is not a commit`]);
  return sha.stdout.trim();
}

/** The outcome of comparing a baseline with the one at a base ref: `failed` and the lines to print. */
interface BaseReport {
  readonly failed: boolean;
  readonly lines: readonly string[];
}

/**
 * Compares the baseline at `baselinePath` (its `counts`) with the same file at `ref`. Fails on
 * every count above the base; a base without the file has nothing to compare. A ref that is no
 * commit and a base file that fails the schema are refusals.
 */
export function compareWithBase(
  baselinePath: string,
  counts: ViolationCounts,
  ref: string,
): BaseReport {
  const path = repoRelative(baselinePath);
  const commit = resolveCommit(ref);
  const spec = `${ref}:${path}`;
  if (!git(["cat-file", "-e", `${commit}:${path}`]).ok) {
    return { failed: false, lines: [`ratchet base: no baseline at ${spec}, nothing to compare`] };
  }
  const blob = git(["cat-file", "blob", `${commit}:${path}`]);
  if (!blob.ok) throw new RatchetFailure([`base baseline invalid: ${spec}`, `  ${blob.stderr}`]);
  const allowed = parseBaselineText(blob.stdout, `base baseline invalid: ${spec}`);
  const { grown } = compareCounts(counts, allowed);
  if (grown.length === 0) {
    return { failed: false, lines: [`ratchet base ok: ${baselinePath} is within ${ref}`] };
  }
  return {
    failed: true,
    lines: [
      ...grown.map(
        ({ file, rule, current, allowed: max }) =>
          `${file}: ${rule} ${String(current)} > ${String(max)} allowed on ${ref}`,
      ),
      `ratchet check failed: ${String(grown.length)} count(s) of ${baselinePath} above ${spec}`,
      FIX_BASE,
    ],
  };
}
