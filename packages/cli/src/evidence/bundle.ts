import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  EvidenceError,
  evidenceBundlePath,
  evidenceDir,
  parseEvidenceBundle,
  serializeEvidenceBundle,
} from "@trellis/core";
import type { EvidenceBundle, EvidenceRun } from "@trellis/core";
import { EvidenceFailure } from "./repo.ts";

function invalid(issues: readonly string[]): EvidenceFailure {
  return new EvidenceFailure(
    `the evidence bundle is invalid:\n${issues.map((i) => `  ${i}`).join("\n")}\nfix or remove the named entries, then capture again`,
  );
}

/**
 * Reads the bundle of `issue` from the repo at `root`, parsed once against the `core` schema and
 * folder rules. Null when `evidence.json` does not exist; an `EvidenceFailure` naming every
 * problem when it is invalid.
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
  try {
    return parseEvidenceBundle(input, issue, entries);
  } catch (error) {
    if (!(error instanceof EvidenceError)) throw error;
    throw invalid(error.issues);
  }
}

/** Writes `evidence.json` of `issue` with `runs`, sorted by id. */
export function writeBundle(root: string, issue: number, runs: readonly EvidenceRun[]): void {
  const file = join(root, evidenceBundlePath(issue));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, serializeEvidenceBundle(issue, runs));
}

/** Writes a transcript at its repo-relative `path`. */
export function writeTranscript(root: string, path: string, output: string): void {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, output);
}

/** The transcript at its repo-relative `path`, or null when the file is missing. */
export function readTranscript(root: string, path: string): string | null {
  const file = join(root, path);
  return existsSync(file) ? readFileSync(file, "utf8") : null;
}
