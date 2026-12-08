import { isAbsolute, relative, resolve, sep } from "node:path";
import type { LintReport } from "@aletha/core";
import { git, resolveCommit } from "./base.ts";
import type { Admission } from "./base.ts";
import { RatchetFailure } from "./failure.ts";

const OPTION = "--admit-new-rules-if-changed";

/** The options `--admit-new-rules-if-changed` depends on, as one ratchet run holds them. */
interface IfChangedUsage {
  readonly admitIfChanged?: readonly string[] | undefined;
  readonly base?: string | undefined;
  readonly admit: boolean;
  readonly admitFrom?: string | undefined;
  readonly files?: readonly string[] | undefined;
}

const CLASHES: readonly (readonly [string, (usage: IfChangedUsage) => boolean, string])[] = [
  [
    "--admit-new-rules",
    ({ admit }) => admit,
    "--admit-new-rules admits new rules whatever the change",
  ],
  [
    "--files",
    ({ files }) => files !== undefined,
    "--files judges the listed files against their own baseline entries",
  ],
  [
    "--admit-from",
    ({ admitFrom }) => admitFrom !== undefined,
    "--admit-from admits what the config change adds, new rules included",
  ],
];

/**
 * `path` as a git pathspec relative to the working directory (POSIX, `.` for the directory
 * itself), or `null` for a path that is empty, starts with `-` (git would read an option), is
 * absolute or leads outside the working directory.
 */
function pathspec(path: string): string | null {
  if (path === "" || path.startsWith("-") || isAbsolute(path)) return null;
  const rel = relative(process.cwd(), resolve(path));
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
  return rel === "" ? "." : rel.split(sep).join("/");
}

/**
 * Refuses `--admit-new-rules-if-changed` next to an option it excludes, without `--base`, and with
 * a path `pathspec` refuses, naming each.
 */
export function refuseAdmitIfChanged(usage: IfChangedUsage): void {
  const paths = usage.admitIfChanged;
  if (paths === undefined) return;
  const clash = CLASHES.find(([, applies]) => applies(usage));
  if (clash !== undefined) {
    const [option, , why] = clash;
    throw new RatchetFailure([`ratchet: ${OPTION} and ${option} exclude each other; ${why}`]);
  }
  if (usage.base === undefined) {
    throw new RatchetFailure([
      `ratchet check: ${OPTION} needs --base <ref>; it compares the listed paths with the merge base of HEAD and <ref>`,
    ]);
  }
  const refused = paths.filter((path) => pathspec(path) === null);
  if (refused.length > 0) {
    throw new RatchetFailure([
      `ratchet check: ${OPTION}: path(s) empty, starting with -, absolute or leading outside the working directory; list paths relative to it`,
      ...refused.map((path) => `  ${JSON.stringify(path)}`),
    ]);
  }
}

/** The merge base of `HEAD` and `ref`'s commit, or `null` when they have none. */
function mergeBase(ref: string): string | null {
  const result = git(["merge-base", "HEAD", resolveCommit(ref)]);
  if (result.ok) return result.stdout.trim();
  if (result.status === 1 && result.stderr === "") return null;
  throw new RatchetFailure([
    `ratchet: cannot find the merge base of HEAD and ${ref}: ${result.stderr}`,
  ]);
}

/**
 * Whether `path` differs from `commit`, working tree included: `git diff --quiet` exits 1, or
 * the path holds an untracked file git does not ignore (`git diff` does not see one). A path
 * absent on both sides is unchanged; present on one side only (added, deleted, renamed) changed.
 */
function differs(commit: string, path: string): boolean {
  const spec = pathspec(path) ?? path;
  const diff = git(["--literal-pathspecs", "diff", "--quiet", "--no-ext-diff", commit, "--", spec]);
  if (diff.status === 1) return true;
  const untracked = diff.ok
    ? git(["--literal-pathspecs", "ls-files", "-z", "--others", "--exclude-standard", "--", spec])
    : diff;
  if (!untracked.ok) {
    throw new RatchetFailure([
      `ratchet: cannot compare ${path} with the merge base: ${untracked.stderr}`,
    ]);
  }
  return untracked.stdout !== "";
}

/** What `check --base` admits and the lines that say why, printed before its base report. */
interface BaseAdmission {
  readonly admission: Admission;
  readonly lines: readonly string[];
}

/**
 * The admission of `check --base <ref>`: without `--admit-new-rules-if-changed`, `--admit-new-rules`
 * as given; with it, new rules exactly when a listed path differs from the merge base of `HEAD`
 * and `ref` (`differs`), naming the changed paths. Without a merge base nothing is admitted, and
 * a line says so; a refusal then names the listed paths as the way a new rule enters.
 */
export function baseAdmission(
  usage: IfChangedUsage,
  ref: string,
  added: LintReport | null,
): BaseAdmission {
  const paths = usage.admitIfChanged;
  if (paths === undefined) return { admission: { newRules: usage.admit, added }, lines: [] };
  const listed = paths.length === 1 ? (paths[0] ?? "") : `one of ${paths.join(", ")}`;
  const refused = {
    newRules: false,
    added,
    how: `is admitted only along with a change to ${listed}`,
  };
  const commit = mergeBase(ref);
  if (commit === null) {
    const line = `ratchet base: no merge base of HEAD and ${ref}: new rules are not admitted`;
    return { admission: refused, lines: [line] };
  }
  const changed = paths.filter((path) => differs(commit, path));
  if (changed.length === 0) return { admission: refused, lines: [] };
  const verb = changed.length === 1 ? "differs" : "differ";
  return {
    admission: { newRules: true, added },
    lines: [
      `ratchet base: ${changed.join(", ")} ${verb} from the merge base with ${ref}: new rules are admitted`,
    ],
  };
}
