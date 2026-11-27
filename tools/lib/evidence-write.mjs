// The locked write of an evidence bundle (#542). Every writer of `.aletha/evidence/<N>/` (`run`,
// `rerun`) re-reads the bundle, writes its transcripts and replaces `evidence.json` (a temp file
// renamed over it) while it holds the exclusive lock `.aletha/.cache/evidence/<N>/lock`, never
// while a proof command runs; so a run that finished while another proof ran is in the re-read
// and kept. The product's twin is `packages/cli/src/evidence/lock.ts`, with the same lock path,
// so a Stage 0 run and a product run serialize too; `tools/` cannot import it, so the two are kept
// in step by the same case table in `evidence-write.test.mjs` and `lock.test.ts`.
import { linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bundleDir, bundlePath, readBundle, sortRuns } from "./evidence-bundle.mjs";
import { sleep } from "./sh.mjs";

/** How long a writer waits for a lock whose holder is alive before it refuses. */
const LOCK_WAIT_MS = 10_000;
/** Milliseconds between two attempts to take a held lock. */
const POLL_MS = 50;

/** A refusal with its reason and next step; the command prints it and exits 1. */
export class EvidenceFailure extends Error {}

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
      throw new EvidenceFailure(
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
  return new EvidenceFailure(
    `the evidence bundle is invalid:\n${errors.map((e) => `  ${e}`).join("\n")}\nfix or remove the named entries, then capture again`,
  );
}

/** The validated bundle of `issue`, null when it does not exist; an invalid one throws. Take the lock first. */
export function readValid(root, issue) {
  const { bundle, errors } = readBundle(root, issue);
  if (errors.length) throw invalidBundle(errors);
  return bundle;
}

/** Writes `text` to the absolute `file` by the temp file `temp` (in the cache folder) and a rename. */
function replaceFile(file, text, temp) {
  writeFileSync(temp, text);
  try {
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/** Whether the bundle's `runs`, as re-read, still hold `replaces` unchanged under its id. */
function unchanged(runs, replaces) {
  return JSON.stringify(runs.find((r) => r.id === replaces.id)) === JSON.stringify(replaces);
}

/**
 * Under the lock: re-reads the bundle of `issue` (an invalid one is refused), writes the transcript
 * of each of `written` (`{ run, output, replaces? }`) and replaces `evidence.json` with the runs
 * as re-read and each written run put in by `upsert(runs, run)`: a run another writer added since
 * this one's first read stays. A `rerun` rewrite names the stored run it was built from as
 * `replaces`; when another writer changed that run meanwhile, the rewrite is dropped and its id
 * returned. A kill between a new id's transcript and the rename leaves a stray transcript, which
 * every later read refuses by name until it is removed: no recovery, as it needs a kill between
 * two syscalls.
 */
export function commitRuns(root, issue, { written, upsert }, io = LIVE) {
  return withBundleLock(
    root,
    issue,
    () => {
      const stored = readValid(root, issue)?.runs ?? [];
      const kept = written.filter((w) => w.replaces === undefined || unchanged(stored, w.replaces));
      mkdirSync(join(root, bundleDir(issue)), { recursive: true });
      for (const { run, output } of kept) writeFileSync(join(root, run.transcript), output);
      const runs = kept.reduce((all, { run }) => upsert(all, run), stored);
      const text = `${JSON.stringify({ schema: 1, issue, runs: sortRuns(runs) }, null, 2)}\n`;
      const temp = join(root, cacheDir(issue), `evidence.json.${io.pid}.tmp`);
      replaceFile(join(root, bundlePath(issue)), text, temp);
      return written.filter((w) => !kept.includes(w)).map((w) => w.run.id);
    },
    io,
  );
}
