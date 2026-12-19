import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, realpathSync } from "node:fs";
import { join, parse, relative, resolve, sep } from "node:path";
import { admitNewRules, compareCounts, forgottenRules, gitEnv, knownRules } from "@aletha/core";
import type { Baseline, CountChange, LintReport } from "@aletha/core";
import { admittedLines, judgeGrown } from "./admit.ts";
import { RatchetFailure, newRuleNote, parseBaselineText } from "./failure.ts";
import { baseValueLines, droppedValuesLines } from "./values.ts";
import type { Where } from "./values.ts";

const FIX_BASE =
  "fix: the baseline only shrinks: restore these counts from the base and fix the violations " +
  "instead; raising the baseline is an owner decision";
const FIX_FORGOTTEN =
  'fix: keep every rule the base knows; a rule without counts stays under "cleared", where ' +
  "`aletha ratchet update` puts it";
const REGULAR_FILE = ["100644", "100755"];

export const DEFAULT_BASELINE_PATH = ".aletha/baseline.json";

interface GitRead {
  readonly limit: number;
  readonly input?: string | undefined;
  readonly options?: readonly string[];
}

/** Reviewed checks pin a ref and keep the same read-only Git settings on ordinary comparisons. */
export interface BaseRef {
  readonly ref: string;
  readonly commit?: string;
  readonly read?: GitRead;
}

/**
 * A bounded upgrade read also forbids fetching, replacing objects and writing optional state.
 * Keep checkout bytes intact even when the file is binary.
 */
export function gitBytes(args: readonly string[], bounded?: GitRead) {
  const env = gitEnv(process.env);
  if (bounded !== undefined) {
    // GIT_CONFIG redirects `git config` alone, hiding filters that `git status` would run.
    Reflect.deleteProperty(env, "GIT_CONFIG");
    env.GIT_NO_LAZY_FETCH = "1";
    env.GIT_ALLOW_PROTOCOL = "";
    env.GIT_OPTIONAL_LOCKS = "0";
    env.GIT_NO_REPLACE_OBJECTS = "1";
  }
  const command = bounded?.options === undefined ? args : [...bounded.options, ...args];
  const result = spawnSync("git", command, {
    env,
    input: bounded?.input,
    maxBuffer: bounded?.limit ?? 256 * 1024 * 1024,
  });
  if (result.error) throw new RatchetFailure([`ratchet: cannot run git: ${result.error.message}`]);
  return result;
}

/** Decode trusted reads strictly: lossy UTF-8 conversion could alias paths or change JSON. */
export function git(args: readonly string[], bounded?: GitRead) {
  const result = gitBytes(args, bounded);
  const { status } = result;
  const stdout =
    bounded === undefined
      ? result.stdout.toString()
      : new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(result.stdout);
  return { ok: status === 0, status, stdout, stderr: result.stderr.toString().trim() };
}

/**
 * The components of `baselinePath` below the top level `root` (a real path), or `null` when the
 * path does not lead into it. The anchor is the shortest prefix whose real path is `root`, so a
 * symlink above the repo (`/var` → `/private/var` on macOS) is resolved while every component
 * below it stays lexical and is checked by the caller.
 */
function belowRoot(baselinePath: string, root: string): string[] | null {
  const full = resolve(baselinePath);
  const top = parse(full).root;
  const parts = full.slice(top.length).split(sep);
  for (let i = 0; i < parts.length; i++) {
    const prefix = join(top, ...parts.slice(0, i));
    if (existsSync(prefix) && realpathSync(prefix) === root) return parts.slice(i);
  }
  return null;
}

/**
 * `baselinePath` relative to the top level of the git repo, POSIX, checked entry by entry on
 * disk below the top level: every component must exist under exactly that name (a
 * case-insensitive file system would otherwise read one file and look up another at the base)
 * and none may be a symlink (which would point the comparison at a different file).
 */
function repoRelative(baselinePath: string, read?: GitRead): string {
  const top = git(["rev-parse", "--show-toplevel"], read);
  if (!top.ok) throw new RatchetFailure([`ratchet: --base needs a git repository: ${top.stderr}`]);
  const root = realpathSync(top.stdout.trim());
  const parts = belowRoot(baselinePath, root);
  if (parts === null) {
    throw new RatchetFailure([`ratchet: baseline ${baselinePath} lies outside the git repository`]);
  }
  let dir = root;
  for (const part of parts) {
    if (!readdirSync(dir).includes(part)) {
      throw new RatchetFailure([
        `ratchet: baseline ${baselinePath}: no entry named exactly "${part}" on disk; spell the path as on disk`,
      ]);
    }
    dir = join(dir, part);
    if (lstatSync(dir).isSymbolicLink()) {
      throw new RatchetFailure([
        `ratchet: baseline ${baselinePath} passes through a symlink (${relative(root, dir)}); --base compares regular files only`,
      ]);
    }
  }
  return parts.join("/");
}

/** The commit `ref` names; a refusal when it names none. */
export function resolveCommit(ref: string, run = git): string {
  // A ref starting with `-` would reach git as an option.
  const sha = ref.startsWith("-")
    ? null
    : run(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  if (sha?.ok !== true) throw new RatchetFailure([`ratchet: base ref ${ref} is not a commit`]);
  return sha.stdout.trim();
}

/**
 * The blob id of `path` (from the top level) in `commit`, or `null` when the commit has no entry
 * there. Any git failure, and an entry that is not a regular file, is a refusal: only a clean
 * listing without the entry means the base has no baseline.
 */
export function baseBlob(commit: string, path: string, spec: string, run = git): string | null {
  const tree = run(["--literal-pathspecs", "ls-tree", "--full-tree", "-z", commit, "--", path]);
  if (!tree.ok) throw new RatchetFailure([`ratchet: cannot list ${spec}: ${tree.stderr}`]);
  if (tree.stdout === "") return null;
  const [mode = "", type, oid = ""] = (tree.stdout.split("\t")[0] ?? "").split(" ");
  if (type !== "blob" || !REGULAR_FILE.includes(mode)) {
    throw new RatchetFailure([
      `base baseline invalid: ${spec}`,
      `  not a regular file (mode ${mode})`,
    ]);
  }
  return oid;
}

/** The outcome of comparing a baseline with the one at a base ref: `failed` and the lines to print. */
interface BaseReport {
  readonly failed: boolean;
  readonly lines: readonly string[];
}

/** One line per count above the base, a summary and the fix; no lines without such counts. */
function grownLines(grown: readonly CountChange[], { path, ref, spec }: Where): string[] {
  if (grown.length === 0) return [];
  return [
    ...grown.map(
      ({ file, rule, current, allowed }) =>
        `${file}: ${rule} ${String(current)} > ${String(allowed)} allowed on ${ref}`,
    ),
    `ratchet check failed: ${String(grown.length)} count(s) of ${path} above ${spec}`,
    FIX_BASE,
  ];
}

/** One line per rule the base knows and the baseline lost, a summary and the fix. */
function forgottenLines(forgotten: readonly string[], { path, spec }: Where): string[] {
  if (forgotten.length === 0) return [];
  return [
    ...forgotten.map((rule) => `${rule}: known to ${spec}, missing from ${path}`),
    `ratchet check failed: ${String(forgotten.length)} rule(s) known to ${spec} missing from ${path}`,
    FIX_FORGOTTEN,
  ];
}

/**
 * What `check --base` admits: rules the base does not know (`--admit-new-rules`, or
 * `--admit-new-rules-if-changed` with a listed path changed), or what the config change adds
 * (`--admit-from`). `how` names, in the refusal's new-rule note, the way such a rule enters.
 */
export interface Admission {
  readonly newRules: boolean;
  readonly added: LintReport | null;
  readonly how?: string | undefined;
}

/**
 * Judges `branch` against `base`: every count above the base fails, except, with `newRules`, the
 * counts of rules the base does not know, and with `added` the counts and values the config
 * change adds (`judgeGrown`), each reported as admitted; a rule the base knows and the branch
 * lost fails too, and so does a measured value above the base's when both hold values.
 */
function judgeBase(
  branch: Baseline,
  base: Baseline,
  admission: Admission,
  where: Where,
): BaseReport {
  const { newRules, added } = admission;
  const { grown } = compareCounts(branch.counts, base.counts);
  const split = admitNewRules(grown, knownRules(base));
  const judged = judgeGrown(added, newRules ? split.refused : grown, branch.values, base.values);
  const forgotten = forgottenRules(base, branch);
  if (judged.counts.length + forgotten.length + judged.values.length === 0) {
    const admitted = (newRules ? split.admitted : []).map(
      ({ rule, count, files }) =>
        `ratchet base: new rule ${rule} admitted: ${String(count)} count(s) in ${String(files)} file(s), not in ${where.ref}'s baseline`,
    );
    return {
      failed: false,
      lines: [
        ...admitted,
        ...admittedLines(judged.admitted, "ratchet base: "),
        `ratchet base ok: ${where.path} is within ${where.ref}`,
      ],
    };
  }
  const silent = newRules || added !== null;
  const unadmitted = silent ? [] : split.admitted.map(({ rule }) => rule);
  const how = admission.how ?? "is admitted only with `--admit-new-rules`";
  return {
    failed: true,
    lines: [
      ...grownLines(judged.counts, where),
      ...baseValueLines(judged.values, where),
      ...newRuleNote(unadmitted, `${where.ref}'s baseline`, how),
      ...forgottenLines(forgotten, where),
    ],
  };
}

/**
 * Compares the baseline at `baselinePath` (`branch`) with the same file at `ref`. Fails on every
 * count above the base (except what `admission` admits), on every measured value above the
 * base's (except what the config change adds), and on every rule the base knows that `branch`
 * lost; a base without the file has nothing to compare. A schema 1 baseline over a schema 2 base
 * fails: its values would be dropped. A ref that is no commit and a base file that fails the
 * schema are refusals.
 */
export function compareWithBase(
  baselinePath: string,
  branch: Baseline,
  { ref, commit, read }: BaseRef,
  admission: Admission,
): BaseReport {
  const path = repoRelative(baselinePath, read);
  const spec = `${ref}:${path}`;
  const oid = baseBlob(commit ?? resolveCommit(ref), path, spec, (args) => git(args, read));
  if (oid === null) {
    return { failed: false, lines: [`ratchet base: no baseline at ${spec}, nothing to compare`] };
  }
  const blob = git(["cat-file", "blob", oid], read);
  if (!blob.ok) throw new RatchetFailure([`ratchet: cannot read ${spec}: ${blob.stderr}`]);
  const base = parseBaselineText(blob.stdout, `base baseline invalid: ${spec}`);
  const where = { path: baselinePath, ref, spec };
  const dropped = droppedValuesLines(branch, base, where);
  return dropped.length > 0
    ? { failed: true, lines: dropped }
    : judgeBase(branch, base, admission, where);
}
