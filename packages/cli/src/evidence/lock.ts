// The lock of an evidence bundle (#542). Every writer of `.aletha/evidence/<N>/` re-reads the
// bundle, writes its transcripts and replaces `evidence.json` (a temp file renamed over it) while
// it holds the exclusive lock `.aletha/.cache/evidence/<N>/lock`, never while a proof command
// runs; so a run that finished while another proof ran is in the re-read and kept. Stage 0's twin
// is `tools/lib/evidence-write.mjs`, with the same lock path, so a Stage 0 run and a product run
// serialize too; `tools/` cannot import this file, so the two are kept in step by the same case
// table in `lock.test.ts` and `tools/lib/evidence-write.test.mjs`.
import { linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { EvidenceFailure, shownPath } from "./repo.ts";

/** The IO a lock needs besides the files: tests hand in their own clock and process table. */
export interface LockIo {
  readonly pid: number;
  alive: (pid: number) => boolean;
  sleep: (ms: number) => void;
  now: () => number;
}

/** How long a writer waits for a lock whose holder is alive before it refuses. */
const LOCK_WAIT_MS = 10_000;
/** Milliseconds between two attempts to take a held lock. */
const POLL_MS = 50;

/** Repo-relative folder of an issue's lock and temp files: ignored by git, never copied. */
function cacheDir(issue: number): string {
  return `.aletha/.cache/evidence/${String(issue)}/`;
}

/** Repo-relative path of the lock of an issue's bundle; Stage 0's `lockPath`. */
function lockPath(issue: number): string {
  return `${cacheDir(issue)}lock`;
}

function errorCode(error: unknown): unknown {
  return error instanceof Error && "code" in error ? error.code : undefined;
}

/** Whether a process with `pid` exists: `kill(pid, 0)` succeeds, or is refused (`EPERM`). */
function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) === "EPERM";
  }
}

/** Blocks this process for `ms` milliseconds, as `sleep` of `tools/lib/sh.mjs`. */
function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

const LIVE: LockIo = { pid: process.pid, alive: pidAlive, sleep, now: Date.now };

/** How a lock is taken: the IO (default: this process's), and `shownIn` for `shownPath`. */
export interface LockOptions {
  readonly io?: LockIo;
  readonly shownIn?: string | undefined;
}

/** Takes the lock if it is free: links a file holding the own pid to it; false when it is held. */
function tryLock(root: string, issue: number, pid: number): boolean {
  const dir = join(root, cacheDir(issue));
  mkdirSync(dir, { recursive: true });
  const temp = join(dir, `lock.${String(pid)}.tmp`);
  writeFileSync(temp, `${String(pid)}\n`);
  try {
    linkSync(temp, join(root, lockPath(issue)));
    return true;
  } catch (error) {
    if (errorCode(error) !== "EEXIST") throw error;
    return false;
  } finally {
    rmSync(temp, { force: true });
  }
}

/** The pid a held lock names, null when it names none, undefined when it is gone already. */
function holderOf(file: string): number | null | undefined {
  let text: string;
  try {
    text = readFileSync(file, "utf8").trim();
  } catch (error) {
    if (errorCode(error) === "ENOENT") return undefined;
    throw error;
  }
  return /^\d+$/.test(text) ? Number(text) : null;
}

function staleLock(shown: string, pid: number | null): EvidenceFailure {
  const names = pid === null ? "names no pid" : `names pid ${String(pid)}, which is not running`;
  return new EvidenceFailure(
    `${shown} ${names}: a process ended while it held the lock; nothing written. Remove it, then run again: rm ${shown}`,
  );
}

/**
 * Takes the lock of `issue`'s bundle. A lock of a live process is tried again every POLL_MS up to
 * LOCK_WAIT_MS, then refused naming it and its pid; a lock of a dead process, or one without a
 * pid, is refused at once with the `rm` that removes it, unless it changed meanwhile (its holder
 * removed it and ended): no takeover, since two processes taking over the same stale lock could
 * each remove the other's new one.
 */
function acquire(root: string, issue: number, io: LockIo, shownIn: string | undefined): void {
  const shown = shownPath(lockPath(issue), shownIn);
  const deadline = io.now() + LOCK_WAIT_MS;
  for (;;) {
    if (tryLock(root, issue, io.pid)) return;
    const pid = holderOf(join(root, lockPath(issue)));
    if (pid === undefined) continue;
    if (pid === null || !io.alive(pid)) {
      if (holderOf(join(root, lockPath(issue))) === pid) throw staleLock(shown, pid);
      continue;
    }
    if (io.now() >= deadline) {
      throw new EvidenceFailure(
        `${shown} is held by pid ${String(pid)} for more than ${String(LOCK_WAIT_MS / 1000)} s; nothing written. Run again when that process has ended; if pid ${String(pid)} is no evidence run, remove the lock: rm ${shown}`,
      );
    }
    io.sleep(POLL_MS);
  }
}

/**
 * Runs `action` while holding the lock of `issue`'s bundle under the state root `root`; the lock
 * goes when it returns or throws.
 */
export function withEvidenceLock<T>(
  root: string,
  issue: number,
  action: () => T,
  { io = LIVE, shownIn }: LockOptions = {},
): T {
  acquire(root, issue, io, shownIn);
  try {
    return action();
  } finally {
    rmSync(join(root, lockPath(issue)), { force: true });
  }
}

/**
 * Writes `text` to the repo-relative `path` by a temp file in the issue's cache folder, named
 * after this process, and a rename.
 */
export function replaceFile(root: string, issue: number, path: string, text: string): void {
  const dir = join(root, cacheDir(issue));
  mkdirSync(dir, { recursive: true });
  const temp = join(dir, `${basename(path)}.${String(process.pid)}.tmp`);
  writeFileSync(temp, text);
  try {
    renameSync(temp, join(root, path));
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}
