import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readlinkSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { ADMISSION_GLOB, UPGRADE_PATH } from "@aletha/core";
import type { LintReport } from "@aletha/core";
import { git, gitBytes, resolveCommit } from "./base.ts";
import type { Admission, BaseRef } from "./base.ts";
import { RatchetFailure } from "./failure.ts";

const OPTION = "--admit-new-rules-if-changed";
const QUIET_DIFF = ["diff", "--quiet", "--no-ext-diff"];
/** Global git option under which a pathspec is a path: no wildcard, no magic. */
const LITERAL = "--literal-pathspecs";
const SUBMODULE = "160000";
const SYMLINK = "120000";
const REFUSED_PATHS = `ratchet check: ${OPTION}: path(s) empty, starting with -, absolute, the working directory itself or outside it; list paths below it, or globs as ${ADMISSION_GLOB}<pattern>, the only pathspec magic taken`;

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

/** A listed path as git takes it: the options before its command and the pathspec after `--`. */
interface Pathspec {
  readonly options: readonly string[];
  readonly spec: string;
}

/**
 * The pathspec of the glob `pattern`, or `null` for one that names nothing (only wildcards: any
 * change would admit) or has an empty, `.` or `..` segment (absolute, or out of the working
 * directory).
 */
function globPathspec(pattern: string): Pathspec | null {
  if (!/[^*?/]/.test(pattern.replace(/\[[^\]]*\]/g, ""))) return null;
  if (pattern.split("/").some((segment) => /^\.{0,2}$/.test(segment))) return null;
  return { options: [], spec: `${ADMISSION_GLOB}${pattern}` };
}

/**
 * `path` as a git pathspec relative to the working directory (POSIX): after `:(glob)` a pattern,
 * else a literal path, a `*` in it included. `null` for a path that is empty, starts with `-` (git
 * would read an option) or with another pathspec magic (`:!`, `:(top)`), is absolute, or is the
 * working directory itself (any change would admit) or outside it.
 */
function pathspec(path: string): Pathspec | null {
  if (path.startsWith(ADMISSION_GLOB)) return globPathspec(path.slice(ADMISSION_GLOB.length));
  if (path === "" || /^[-:]/.test(path) || isAbsolute(path)) return null;
  const rel = relative(process.cwd(), resolve(path));
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
  return { options: [LITERAL], spec: rel.split(sep).join("/") };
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
      REFUSED_PATHS,
      ...refused.map((path) => `  ${JSON.stringify(path)}`),
    ]);
  }
}

/** `pathspec` of a path `refuseAdmitIfChanged` let through. */
function checkedPathspec(path: string): Pathspec {
  const checked = pathspec(path);
  if (checked === null) throw new RatchetFailure([REFUSED_PATHS, `  ${JSON.stringify(path)}`]);
  return checked;
}

/** The merge base of `HEAD` and `ref`'s commit, or `null` when they have none. */
function mergeBase({ ref, commit, read }: BaseRef): string | null {
  const result = git(["merge-base", "HEAD", commit ?? resolveCommit(ref)], read);
  if (result.ok) return result.stdout.trim();
  if (result.status === 1 && result.stderr === "") return null;
  throw new RatchetFailure([
    `ratchet: cannot find the merge base of HEAD and ${ref}: ${result.stderr}`,
  ]);
}

/** The stdout of git `args`; a refusal naming `path` when git fails. */
function gitOut(args: readonly string[], path: string, read: BaseRef["read"]): string {
  const result = git(args, read);
  if (!result.ok) {
    throw new RatchetFailure([
      `ratchet: cannot compare ${path} with the merge base: ${result.stderr}`,
    ]);
  }
  return result.stdout;
}

/** Whether `git diff --quiet` of `sides` finds a difference (exit 1); any other failure refuses. */
function diffFinds(sides: readonly string[], path: string, read: BaseRef["read"]): boolean {
  const { options, spec } = checkedPathspec(path);
  const result = git([...options, ...QUIET_DIFF, ...sides, "--", spec], read);
  if (result.status === 1 && (read === undefined || result.stderr === "")) return true;
  if (result.ok) return false;
  throw new RatchetFailure([
    `ratchet: cannot compare ${path} with the merge base: ${result.stderr}`,
  ]);
}

/** The git object id of a blob holding `content`, in the hash of the repo (`oid`'s length). */
function blobId(content: Buffer, oid: string): string {
  const hash = createHash(oid.length === 64 ? "sha256" : "sha1");
  hash.update(`blob ${String(content.length)}\0`);
  return hash.update(content).digest("hex");
}

/** A disabled smudge driver can make a fresh checkout look edited. Never infer admission from it. */
function refuseFiltered(file: string, read: BaseRef["read"]): void {
  const options = read?.options;
  if (!options?.some((key) => key.endsWith(".smudge=") || key.endsWith(".process="))) return;
  const attribute = gitOut(["check-attr", "-z", "filter", "--", file], file, read).split("\0")[2];
  if (
    attribute === undefined ||
    options.includes(`filter.${attribute}.smudge=`) ||
    options.includes(`filter.${attribute}.process=`)
  ) {
    throw new RatchetFailure([
      `ratchet: cannot establish a change to ${file} without an external checkout filter; use an unfiltered checkout`,
    ]);
  }
}

/**
 * The bytes a checkout of the index entry of `file` (relative to the working directory) writes:
 * `git cat-file --filters`, so end-of-line conversion, `ident` and filter drivers apply as they
 * would in a fresh clone of this tree.
 */
function checkoutBytes(file: string, path: string, read: BaseRef["read"]): Buffer {
  const result = gitBytes(["cat-file", "--filters", `:./${file}`], read);
  if (result.status !== 0) {
    const stderr = result.stderr.toString().trim();
    throw new RatchetFailure([`ratchet: cannot compare ${path} with the merge base: ${stderr}`]);
  }
  return result.stdout;
}

/**
 * Whether the working-tree file `file` differs from its index entry (`mode`, `oid`): missing, or
 * of another kind, is changed; a symlink by its target; a regular file only when its bytes differ
 * both from the blob (as `git hash-object --no-filters` sees them) and from what checking the blob
 * out writes (`checkoutBytes`). So neither a branch that only changes `.gitattributes` nor a
 * checkout's conversion (`core.autocrlf`, `eol`) makes an unchanged file count. A submodule is
 * judged through the trees and the index only.
 */
function fileDiffers(
  file: string,
  entry: { mode: string; oid: string },
  path: string,
  read: BaseRef["read"],
): boolean {
  const { mode, oid } = entry;
  if (mode === SUBMODULE) return false;
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (stat === undefined) return true;
  if (mode === SYMLINK) {
    return !stat.isSymbolicLink() || blobId(Buffer.from(readlinkSync(file)), oid) !== oid;
  }
  if (!stat.isFile()) return true;
  const content = readFileSync(file);
  if (blobId(content, oid) === oid || content.equals(checkoutBytes(file, path, read))) return false;
  refuseFiltered(file, read);
  return true;
}

/** Whether a tracked file under `path` differs in the working tree from the index (`fileDiffers`). */
function workTreeDiffers(path: string, read: BaseRef["read"]): boolean {
  const { options, spec } = checkedPathspec(path);
  const listed = gitOut([...options, "ls-files", "-z", "--stage", "--", spec], path, read);
  return listed
    .split("\0")
    .filter((entry) => entry !== "")
    .some((entry) => {
      const [meta = "", file = ""] = entry.split("\t");
      const [mode = "", oid = ""] = meta.split(" ");
      return fileDiffers(file, { mode, oid }, path, read);
    });
}

/**
 * Whether `path` differs from `commit`, working tree included: the trees of `commit` and `HEAD`,
 * `HEAD` and the index (object ids, no conversion), the index and the working tree
 * (`workTreeDiffers`), or an untracked file git does not ignore. A path absent on both sides is
 * unchanged; present on one side only (added, deleted, renamed) changed. A glob differs when one
 * file it matches does.
 */
function differs(commit: string, path: string, read: BaseRef["read"]): boolean {
  if (diffFinds([commit, "HEAD"], path, read)) return true;
  if (diffFinds(["--cached", "HEAD"], path, read)) return true;
  const { options, spec } = checkedPathspec(path);
  const others = [...options, "ls-files", "-z", "--others"];
  // An ignored local approval is still a proposal edit, not an ordinary config change.
  if (read === undefined || path !== UPGRADE_PATH) others.push("--exclude-standard");
  if (gitOut([...others, "--", spec], path, read) !== "") return true;
  return workTreeDiffers(path, read);
}

/** A proposal edited on either side of a divergent history is not a new-rule admission. */
function proposalChanged(base: BaseRef, ancestor: string): boolean {
  const { commit, read } = base;
  if (read === undefined || commit === undefined) return false;
  if (differs(commit, UPGRADE_PATH, read)) return true;
  return ancestor !== commit && differs(ancestor, UPGRADE_PATH, read);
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
  base: BaseRef,
  added: LintReport | null,
): BaseAdmission {
  const { ref, read } = base;
  const paths = usage.admitIfChanged;
  if (paths === undefined) return { admission: { newRules: usage.admit, added }, lines: [] };
  const listed = paths.length === 1 ? (paths[0] ?? "") : `one of ${paths.join(", ")}`;
  const refused = {
    newRules: false,
    added,
    how: `is admitted only along with a change to ${listed}`,
  };
  const commit = mergeBase(base);
  if (commit === null) {
    const line = `ratchet base: no merge base of HEAD and ${ref}: new rules are not admitted`;
    return { admission: refused, lines: [line] };
  }
  if (proposalChanged(base, commit)) {
    return {
      admission: { ...refused, how: "must be admitted separately from proposal edits" },
      lines: ["ratchet base: proposal edits admit no new rules"],
    };
  }
  const changed = paths.filter((path) => differs(commit, path, read));
  if (changed.length === 0) return { admission: refused, lines: [] };
  const verb = changed.length === 1 ? "differs" : "differ";
  return {
    admission: { newRules: true, added },
    lines: [
      `ratchet base: ${changed.join(", ")} ${verb} from the merge base with ${ref}: new rules are admitted`,
    ],
  };
}
