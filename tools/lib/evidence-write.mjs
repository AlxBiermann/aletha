// The lock of an evidence bundle (#542). Stage 0 writes no bundle since #402: the product's
// `run` and `rerun` (`packages/cli/src/evidence/lock.ts`) re-read the bundle, write its
// transcripts and rename a new `evidence.json` over it while they hold the exclusive lock
// `.aletha/.cache/evidence/<N>/lock`. `tools/evidence.mjs` takes the same lock to read the bundle
// (`readValid`), before it hands over and when it checks what the product wrote. `tools/` cannot
// import the product, so the two locks are kept in step by the same case table in
// `evidence-write.test.mjs` and `lock.test.ts`.
import { linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readBundle } from "./evidence-bundle.mjs";
import { sleep } from "./sh.mjs";

/** How long a writer waits for a lock whose holder is alive before it refuses. */
const LOCK_WAIT_MS = 10_000;
/** Milliseconds between two attempts to take a held lock. */
const POLL_MS = 50;

/** A refusal with its reason and next step; the command prints it and exits 1. */
export class EvidenceFailure extends Error {}

/** The refusal of a bundle that fails validation, told apart from the lock's refusals. */
export class InvalidBundle extends EvidenceFailure {}

/** The refusal to take a bundle's lock: held by a live writer too long, or left by a dead one. */
export class LockRefused extends EvidenceFailure {}

/** Repo-relative folder of an issue's lock and temp files: ignored by git, never copied. */
function cacheDir(issue) {
  return `.aletha/.cache/evidence/${issue}/`;
}

/** Repo-relative path of the lock of an issue's bundle; the product's `lockPath`. */
function lockPath(issue) {
  return `${cacheDir(issue)}lock`;
}

/** Whether a process with `pid` exists: `kill(pid, 0)` succeeds, or is refused (`EPERM`). */
function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

/** The IO a lock needs besides the files: tests hand in their own clock and process table. */
const LIVE = { pid: process.pid, alive: pidAlive, sleep, now: Date.now };

/** Takes the lock if it is free: links a file holding the own pid to it; false when it is held. */
function tryLock(root, issue, pid) {
  const dir = join(root, cacheDir(issue));
  mkdirSync(dir, { recursive: true });
  const temp = join(dir, `lock.${pid}.tmp`);
  writeFileSync(temp, `${pid}\n`);
  try {
    linkSync(temp, join(root, lockPath(issue)));
    return true;
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    return false;
  } finally {
    rmSync(temp, { force: true });
  }
}

/** The pid a held lock names, null when it names none, undefined when it is gone already. */
function holderOf(file) {
  let text;
  try {
    text = readFileSync(file, "utf8").trim();
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
  return /^\d+$/.test(text) ? Number(text) : null;
}

function staleLock(shown, pid) {
  const names = pid === null ? "names no pid" : `names pid ${pid}, which is not running`;
  return new LockRefused(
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
function acquire(root, issue, io) {
  const shown = lockPath(issue);
  const deadline = io.now() + LOCK_WAIT_MS;
  for (;;) {
    if (tryLock(root, issue, io.pid)) return;
    const pid = holderOf(join(root, shown));
    if (pid === undefined) continue;
    if (pid === null || !io.alive(pid)) {
      if (holderOf(join(root, shown)) === pid) throw staleLock(shown, pid);
      continue;
    }
    if (io.now() >= deadline) {
      throw new LockRefused(
        `${shown} is held by pid ${pid} for more than ${LOCK_WAIT_MS / 1000} s; nothing written. Run again when that process has ended; if pid ${pid} is no evidence run, remove the lock: rm ${shown}`,
      );
    }
    io.sleep(POLL_MS);
  }
}

/** Runs `action` while holding the lock of `issue`'s bundle; the lock goes when it returns or throws. */
export function withBundleLock(root, issue, action, io = LIVE) {
  acquire(root, issue, io);
  try {
    return action();
  } finally {
    rmSync(join(root, lockPath(issue)), { force: true });
  }
}

/** The refusal for an invalid bundle, naming every problem. */
function invalidBundle(errors) {
  return new InvalidBundle(
    `the evidence bundle is invalid:\n${errors.map((e) => `  ${e}`).join("\n")}\nfix or remove the named entries, then capture again`,
  );
}

/** The validated bundle of `issue`, null when it does not exist; an invalid one throws. Take the lock first. */
export function readValid(root, issue) {
  const { bundle, errors } = readBundle(root, issue);
  if (errors.length) throw invalidBundle(errors);
  return bundle;
}
