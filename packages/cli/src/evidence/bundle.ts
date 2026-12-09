import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  EvidenceError,
  evidenceBundlePath,
  evidenceDir,
  evidenceRoundsPath,
  evidenceUsagePath,
  parseEvidenceBundle,
  roundsFileIssues,
  serializeEvidenceBundle,
  upsertRun,
  usageFileIssues,
} from "@aletha/core";
import type { EvidenceBundle, EvidenceRun } from "@aletha/core";
import { replaceFile, withEvidenceLock } from "./lock.ts";
import type { LockIo } from "./lock.ts";
import { EvidenceFailure } from "./repo.ts";

function invalid(issues: readonly string[]): EvidenceFailure {
  return new EvidenceFailure(
    `the evidence bundle is invalid:\n${issues.map((i) => `  ${i}`).join("\n")}\nfix or remove the named entries, then capture again`,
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

/**
 * Reads the bundle of `issue` from the repo at `root`, parsed once against the `core` schema and
 * folder rules, its `usage.jsonl` and `rounds.jsonl` too. Null when `evidence.json` does not
 * exist; an `EvidenceFailure` naming every problem when it is invalid.
 */
export function readBundle(root: string, issue: number): EvidenceBundle | null {
  const file = join(root, evidenceBundlePath(issue));
  if (!existsSync(file)) return null;
  let input: unknown;
  try {
    input = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw invalid([`${evidenceBundlePath(issue)}: invalid JSON (${reason})`]);
  }
  const entries = readdirSync(join(root, evidenceDir(issue)), { withFileTypes: true })
    .map((e) => ({ name: e.name, isFile: e.isFile() }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  let bundle: EvidenceBundle | null = null;
  let issues: readonly string[] = [];
  try {
    bundle = parseEvidenceBundle(input, issue, entries);
  } catch (error) {
    if (!(error instanceof EvidenceError)) throw error;
    issues = error.issues;
  }
  const all = [...issues, ...usageIssues(root, issue), ...roundsIssues(root, issue)];
  if (bundle === null || all.length > 0) throw invalid(all);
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
  io?: LockIo,
): string[] {
  return withEvidenceLock(
    root,
    issue,
    () => {
      const stored = readBundle(root, issue)?.runs ?? [];
      const kept = written.filter((w) => w.replaces === undefined || unchanged(stored, w.replaces));
      const runs = kept.reduce((all, { run }) => upsertRun(all, run), stored);
      for (const { run, output } of kept) writeTranscript(root, run.transcript, output);
      writeBundle(root, issue, runs);
      return written.filter((w) => !kept.includes(w)).map((w) => w.run.id);
    },
    io,
  );
}

/** The transcript at its repo-relative `path`, or null when the file is missing. */
export function readTranscript(root: string, path: string): string | null {
  const file = join(root, path);
  return existsSync(file) ? readFileSync(file, "utf8") : null;
}
