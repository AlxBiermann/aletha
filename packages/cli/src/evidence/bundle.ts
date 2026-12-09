import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  DELOS_RECEIPTS_ROOT,
  EVIDENCE_ROOT,
  EvidenceError,
  evidenceBundlePath,
  evidenceDir,
  evidenceRoundsPath,
  evidenceUsagePath,
  parseEvidenceBundle,
  roundsFileIssues,
  serializeEvidenceBundle,
  unkeyedRootIssues,
  upsertRun,
  usageFileIssues,
} from "@aletha/core";
import type { EvidenceBundle, EvidenceRun, FolderEntry } from "@aletha/core";
import { replaceFile, withEvidenceLock } from "./lock.ts";
import type { LockOptions } from "./lock.ts";
import { EvidenceFailure } from "./repo.ts";

/** The refusal of an invalid bundle; in the local folder (`shownIn`) it names that folder. */
function invalid(issues: readonly string[], shownIn: string | undefined): EvidenceFailure {
  const where = shownIn === undefined ? "" : ` in ${shownIn}`;
  return new EvidenceFailure(
    `the evidence bundle${where} is invalid:\n${issues.map((i) => `  ${i}`).join("\n")}\nfix or remove the named entries, then capture again`,
  );
}

/** The text of the repo-relative `path` under `root`; null when it is no regular file. */
function regularFileText(root: string, path: string): string | null {
  const file = join(root, path);
  return existsSync(file) && statSync(file).isFile() ? readFileSync(file, "utf8") : null;
}

/**
 * Problems of the bundle's `usage.jsonl` (#635) at `root`; none when it is absent, valid or no
 * regular file (the folder rules name such an entry).
 */
function usageIssues(root: string, issue: number): string[] {
  const text = regularFileText(root, evidenceUsagePath(issue));
  return text === null ? [] : usageFileIssues(issue, text);
}

/**
 * Problems of the bundle's `rounds.jsonl` (#612) at `root`; none when it is absent, valid or no
 * regular file (the folder rules name such an entry).
 */
function roundsIssues(root: string, issue: number): string[] {
  const text = regularFileText(root, evidenceRoundsPath(issue));
  return text === null ? [] : roundsFileIssues(issue, text);
}

const byName = (a: { name: string }, b: { name: string }) =>
  a.name < b.name ? -1 : a.name > b.name ? 1 : 0;

/**
 * The entries of the repo-relative folder `dir` (trailing slash) under `root`, by name, each as
 * `lstat` sees it: empty when `dir` is absent, null when it is there but no directory (a symbolic
 * link to one included).
 */
function listing(root: string, dir: string): FolderEntry[] | null {
  const path = join(root, dir.slice(0, -1));
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat === undefined) return [];
  if (!stat.isDirectory()) return null;
  return readdirSync(path, { withFileTypes: true })
    .map((e): FolderEntry => {
      const kind = e.isFile() ? "file" : e.isDirectory() ? "directory" : "other";
      return { name: e.name, kind };
    })
    .sort(byName);
}

/** The bundle of `issue` parsed against the `core` schema and folder rules, or every problem. */
function parsedBundle(
  root: string,
  issue: number,
): { bundle: EvidenceBundle | null; issues: readonly string[] } {
  let input: unknown;
  try {
    input = JSON.parse(readFileSync(join(root, evidenceBundlePath(issue)), "utf8"));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { bundle: null, issues: [`${evidenceBundlePath(issue)}: invalid JSON (${reason})`] };
  }
  const entries = readdirSync(join(root, evidenceDir(issue)), { withFileTypes: true })
    .map((e) => ({ name: e.name, isFile: e.isFile() }))
    .sort(byName);
  const files = [...usageIssues(root, issue), ...roundsIssues(root, issue)];
  try {
    return { bundle: parseEvidenceBundle(input, issue, entries), issues: files };
  } catch (error) {
    if (!(error instanceof EvidenceError)) throw error;
    return { bundle: null, issues: [...error.issues, ...files] };
  }
}

/**
 * Reads the bundle of `issue` from the repo at `root`, parsed once against the `core` schema and
 * folder rules, its `usage.jsonl` and `rounds.jsonl` too, after the roots no key covers
 * (`unkeyedRootIssues`, #915): a stray entry at `.aletha/evidence/` or under `.delos/receipts/`
 * refuses every bundle. Null when `evidence.json` does not exist and the roots hold no stray; an
 * `EvidenceFailure` naming every problem otherwise, and the local folder `shownIn` when it is the
 * state root `root`.
 */
export function readBundle(root: string, issue: number, shownIn?: string): EvidenceBundle | null {
  const strays = unkeyedRootIssues(
    listing(root, EVIDENCE_ROOT),
    listing(root, DELOS_RECEIPTS_ROOT),
  );
  if (!existsSync(join(root, evidenceBundlePath(issue)))) {
    if (strays.length > 0) throw invalid(strays, shownIn);
    return null;
  }
  const { bundle, issues } = parsedBundle(root, issue);
  const all = [...strays, ...issues];
  if (bundle === null || all.length > 0) throw invalid(all, shownIn);
  return bundle;
}

/**
 * Replaces `evidence.json` of `issue` with `runs`, sorted by id, through a temp file and a rename,
 * so a reader sees the old or the new bundle whole. A read-modify-write holds the lock around it.
 */
export function writeBundle(root: string, issue: number, runs: readonly EvidenceRun[]): void {
  mkdirSync(join(root, evidenceDir(issue)), { recursive: true });
  replaceFile(root, issue, evidenceBundlePath(issue), serializeEvidenceBundle(issue, runs));
}

/** Writes a transcript at its repo-relative `path`. */
function writeTranscript(root: string, path: string, output: string): void {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, output);
}

/** A run to write with its transcript; a `rerun` rewrite names the stored run it was built from. */
export interface WrittenRun {
  run: EvidenceRun;
  output: string;
  replaces?: EvidenceRun;
}

/** Whether the bundle's `runs`, as re-read, still hold `replaces` unchanged under its id. */
function unchanged(runs: readonly EvidenceRun[], replaces: EvidenceRun): boolean {
  return JSON.stringify(runs.find((r) => r.id === replaces.id)) === JSON.stringify(replaces);
}

/**
 * Under the lock (#542): re-reads the bundle of `issue` (an invalid one is refused), writes the
 * transcript of each written run and replaces `evidence.json` with the runs as re-read, each
 * written run upserted by id: a run another writer added since this one's first read stays. A
 * rewrite whose `replaces` another writer changed meanwhile is dropped; their ids are returned.
 * A kill between a new id's transcript and the rename leaves a stray transcript, which every
 * later read refuses by name until it is removed: no recovery, as it needs a kill between two
 * syscalls.
 */
export function commitRuns(
  root: string,
  issue: number,
  written: readonly WrittenRun[],
  options: LockOptions = {},
): string[] {
  return withEvidenceLock(
    root,
    issue,
    () => {
      const stored = readBundle(root, issue, options.shownIn)?.runs ?? [];
      const kept = written.filter((w) => w.replaces === undefined || unchanged(stored, w.replaces));
      const runs = kept.reduce((all, { run }) => upsertRun(all, run), stored);
      for (const { run, output } of kept) writeTranscript(root, run.transcript, output);
      writeBundle(root, issue, runs);
      return written.filter((w) => !kept.includes(w)).map((w) => w.run.id);
    },
    options,
  );
}

/** The transcript at its repo-relative `path`, or null when the file is missing. */
export function readTranscript(root: string, path: string): string | null {
  const file = join(root, path);
  return existsSync(file) ? readFileSync(file, "utf8") : null;
}
