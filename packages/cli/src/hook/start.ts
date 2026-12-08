import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { parseSessionStart, sessionStartPath } from "@aletha/core";
import type { SessionStart } from "@aletha/core";
import { hookObject } from "./codecs.ts";
import { gitEnv, workTreeFingerprint } from "./fingerprint.ts";

// `aletha hook start` (#731, docs/architecture/session-start.md): a harness calls it when a session
// starts; it records the fingerprint of the work tree, once per session id, so the stop hook can
// tell whether the session changed anything. It never blocks and never prints to stdout.

/** The harnesses `aletha hook start --harness` speaks to. */
export const START_HARNESSES = ["claude", "omp"] as const;
export type StartHarness = (typeof START_HARNESSES)[number];

/** `session_id` of the harness's input when it is a non-empty string; else none. */
function sessionId(stdin: string): string | undefined {
  const session = hookObject(stdin).session_id;
  return typeof session === "string" && session !== "" ? session : undefined;
}

/**
 * One harness's session-start contract: the session id in its stdin. Claude Code's `SessionStart`
 * (https://code.claude.com/docs/en/hooks) sends `session_id` and `source` (`startup`, `resume`,
 * `clear`, `compact`); every source is recorded alike, the first record wins. omp's extension
 * sends `{"session_id": ctx.sessionManager.getSessionId()}` from its `session_start` and
 * `session_switch` handlers.
 */
const CODECS: Readonly<Record<StartHarness, (stdin: string) => string | undefined>> = {
  claude: sessionId,
  omp: sessionId,
};

export interface StartHookOptions {
  readonly harness: StartHarness;
  /** The harness's session-start JSON as read from stdin. */
  readonly stdin: string;
  /** Where the harness runs the hook; the record goes under its git work tree's top level. */
  readonly cwd?: string;
  /** Environment of git. Default: `process.env`. */
  readonly env?: NodeJS.ProcessEnv;
}

export interface StartHookOutput {
  /** Always empty: Claude Code adds a `SessionStart` hook's stdout to the session's context. */
  readonly stdout: "";
  readonly stderr: string;
}

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

/** An error as a line without absolute paths: its code when it has one, else its message. */
function cause(error: unknown): string {
  if (error instanceof Error && "code" in error && typeof error.code === "string")
    return error.code;
  return error instanceof Error ? error.message : String(error);
}

/** The top level of the git work tree at `cwd`, or null outside one. */
function topLevel(cwd: string, env: NodeJS.ProcessEnv): string | null {
  const result = spawnSync("git", ["rev-parse", "--show-toplevel"], {
    cwd,
    env: gitEnv(env),
    encoding: "utf8",
  });
  // @types/node types it as a string, but it is null when git could not be spawned.
  const out = (result.stdout as string | null)?.trim() ?? "";
  return result.status === 0 && out !== "" ? out : null;
}

/** The record of `session` in `file`; a missing or invalid file, or another id's, is none. */
function readRecord(file: string, session: string): SessionStart | null {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return null;
  }
  return parseSessionStart(text, session);
}

/**
 * The first existing component of the relative folder `dir` under `root` that is a symlink, or
 * null: a planted link there would send the record's writes outside the work tree.
 */
function symlinkIn(root: string, dir: string): string | null {
  let at = "";
  for (const part of dir.split("/")) {
    at = at === "" ? part : `${at}/${part}`;
    const stat = lstatSync(join(root, at), { throwIfNoEntry: false });
    if (stat === undefined) return null;
    if (stat.isSymbolicLink()) return at;
  }
  return null;
}

/**
 * Puts the written `temp` at `file` unless a valid record of `session` is there: a hard link,
 * which fails when `file` exists, so of two starts at once the first keeps its record; an invalid
 * file is replaced.
 */
function claim(temp: string, file: string, session: string): void {
  try {
    linkSync(temp, file);
  } catch (error) {
    if (cause(error) !== "EEXIST") throw error;
    if (readRecord(file, session) === null) renameSync(temp, file);
  }
}

/**
 * Writes `record` to `path` under `root` unless one is there; null, or why it could not. The temp
 * file is created exclusively, so a symlink planted at its name is not followed either.
 */
function save(root: string, path: string, record: SessionStart): string | null {
  const link = symlinkIn(root, dirname(path));
  if (link !== null) return `${link} is a symlink`;
  const file = join(root, path);
  const temp = `${file}.${String(process.pid)}.tmp`;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(temp, `${JSON.stringify(record)}\n`, { flag: "wx" });
    claim(temp, file, record.session);
    return null;
  } catch (error) {
    return `cannot write ${path} (${cause(error)})`;
  } finally {
    removeQuietly(temp);
  }
}

/** Removes a leftover temp file; one whose directory cannot be reached was never written. */
function removeQuietly(path: string): void {
  try {
    rmSync(path, { force: true });
  } catch {
    // Its directory is what failed: nothing was written there.
  }
}

/** Records the session's start; null, or why nothing was recorded. */
function record(options: StartHookOptions): string | null {
  const env = options.env ?? process.env;
  const session = CODECS[options.harness](options.stdin);
  if (session === undefined) return "stdin names no session_id";
  const root = topLevel(options.cwd ?? process.cwd(), env);
  if (root === null) return "the working directory is not in a git work tree";
  const path = sessionStartPath(session, sha256);
  if (readRecord(join(root, path), session) !== null) return null;
  return save(root, path, { session, fingerprint: workTreeFingerprint(root, env) });
}

/**
 * Records the fingerprint of the work tree a session starts on in
 * `.aletha/.cache/sessions/<sha256 of the id>.json`; a later start of the same session keeps the
 * first record. stdout stays empty; no session id, no git work tree or a failure records nothing
 * and says why in one stderr line.
 */
export function startHook(options: StartHookOptions): StartHookOutput {
  let why: string | null;
  try {
    why = record(options);
  } catch (error) {
    why = cause(error);
  }
  return { stdout: "", stderr: why === null ? "" : `hook start: ${why}; nothing recorded\n` };
}
