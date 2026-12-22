import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { GithubSnapshotError, ciData, githubRepo, parseGithubSnapshot } from "@aletha/core";
import type { CiData, GithubSnapshot, RequiredChecks } from "@aletha/core";
import { MetricsFailure, originUrl } from "./git.ts";

/**
 * A checked `--github` snapshot: its repository (`<owner>/<name>`), its CI data, the checks the default branch requires (undefined:
 * the snapshot does not hold them) and the line text output starts with.
 */
export interface LoadedSnapshot {
  readonly repo: string;
  readonly requiredChecks: RequiredChecks | undefined;
  readonly ci: CiData;
  readonly line: string;
}

/** The parsed JSON of `file` (from `cwd`); a `MetricsFailure` naming the file otherwise. */
function readJson(command: string, file: string, cwd: string): unknown {
  let text: string;
  try {
    text = readFileSync(resolve(cwd, file), "utf8");
  } catch (error) {
    const reason =
      (error as NodeJS.ErrnoException).code === "ENOENT" ? "no such file" : String(error);
    throw new MetricsFailure([
      `${command}: cannot read --github ${file}: ${reason}`,
      `fix: write it with \`aletha metrics fetch --since <YYYY-MM-DD> --out ${file}\``,
    ]);
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new MetricsFailure([`${command}: --github ${file} is not JSON: ${String(error)}`]);
  }
}

/** `input` checked by `parseGithubSnapshot`; a refusal lists one problem per line, key path first. */
function parseSnapshot(command: string, file: string, input: unknown): GithubSnapshot {
  try {
    return parseGithubSnapshot(input);
  } catch (error) {
    if (!(error instanceof GithubSnapshotError)) throw error;
    throw new MetricsFailure([
      `${command}: --github ${file} is not a valid snapshot; nothing computed:`,
      ...error.issues,
      `fix: write it again with \`aletha metrics fetch --since <YYYY-MM-DD> --out ${file}\``,
    ]);
  }
}

/**
 * The line naming `snapshot`; refuses one of another repository than the `origin` remote's on
 * GitHub (names compared case-insensitively, as GitHub does). Without such a remote the snapshot
 * is accepted and the line says it was not compared.
 */
function checkRepo(command: string, snapshot: GithubSnapshot, cwd: string): string {
  const line = `github snapshot: ${snapshot.repo} from ${snapshot.since}, fetched ${snapshot.fetchedAt}`;
  const remote = originUrl(cwd);
  const origin = remote === null ? null : githubRepo(remote);
  if (origin === null) return `${line}; not compared: no GitHub origin remote`;
  const name = `${origin.owner}/${origin.repo}`;
  if (name.toLowerCase() === snapshot.repo.toLowerCase()) return line;
  throw new MetricsFailure([
    `${command}: the snapshot is of ${snapshot.repo}, but the origin remote is ${name}`,
    "fix: fetch one of this repository with `aletha metrics fetch --since <YYYY-MM-DD>`",
  ]);
}

/**
 * Reads, checks and digests the `--github` snapshot `file` (from `cwd`) of `command`. Refuses a
 * missing or unreadable file, invalid JSON, a snapshot that breaks the schema and one of another
 * repository, each before git history is read. Offline.
 */
export function readSnapshot(command: string, file: string, cwd: string): LoadedSnapshot {
  const snapshot = parseSnapshot(command, file, readJson(command, file, cwd));
  const { repo, requiredChecks } = snapshot;
  return { repo, line: checkRepo(command, snapshot, cwd), ci: ciData(snapshot), requiredChecks };
}
