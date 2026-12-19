import { createHash, randomUUID } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  constants,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import type { Dirent, Stats } from "node:fs";
import { dirname, join } from "node:path";
import {
  UsageFileError,
  advisoryUsageLine,
  evidenceUsagePath,
  parseUsageRecords,
} from "@aletha/core";
import type { AdvisoryUsage } from "@aletha/core";
import { localUsagePath } from "../hook/index.ts";

// Advisory calls (#1124) between their dispatch and the ticket's usage file (#1126;
// docs/architecture/usage.md): a command that dispatched a call stages its metadata in a private
// folder of the usage cache, bound to the work tree, the ticket and the branch instance it ran
// on, and `aletha usage record` imports what its own work context staged, once. Staged files are
// input like any other: nothing of them is trusted, copied or named in a diagnostic.

type Reported<T> = T extends unknown ? Omit<T, "schema" | "issue"> : never;
/** One dispatched call as its producer reports it: #1124's fields without `schema` and `issue`. */
export type AdvisoryCall = Reported<AdvisoryUsage>;

/** The work context of a capture or an import, read from git and the policy, never from input. */
export interface WorkContext {
  /** The work tree's top folder. */
  readonly root: string;
  /** The state root (`stateRoot`): the usage cache and both usage files are under it. */
  readonly state: string;
  /** The checked-out ticket branch. */
  readonly branch: string;
  /** What tells this branch from an older one of its name: its oldest reflog entry. */
  readonly instance: string;
  readonly issue: number;
  /** The policy keeps usage local (`"usage": "local"`). */
  readonly local: boolean;
}

/** `staged`, or why not: the call is no valid one, its ID is staged with other data, or the storage refused. */
export type StageOutcome = "staged" | "invalid" | "conflict" | "failed";

/** What an import did, as complete output lines. */
export interface PendingImport {
  /** One line per usage file that got calls. */
  readonly stdout: readonly string[];
  /** Calls that stay staged without being a failure. */
  readonly warnings: readonly string[];
  /** Calls that were refused or could not be written; all of them stay staged. */
  readonly failed: readonly string[];
}

/** The folder of staged calls in the usage cache, which git ignores and the local usage file is in. */
const PENDING = "pending";
/** A staged call's file: its call ID. */
const RECORD = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.json$/;
/** More than a binding line and the longest valid call line. */
const MAX_RECORD_BYTES = 1024;
const READ = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const APPEND = constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW;

/** Storage that is not what it must be (a symlink, another file type) or that the file system refused. */
class StorageRefusal extends Error {}

/**
 * `run()`; null when the file system answers `absent`. Any other refusal of it is a
 * `StorageRefusal` without the system's text, and what is no file-system error is rethrown.
 */
function fs<T>(run: () => T, absent = "ENOENT"): T | null {
  try {
    return run();
  } catch (error) {
    if (!(error instanceof Error) || !("syscall" in error)) throw error;
    if ("code" in error && error.code === absent) return null;
    throw new StorageRefusal();
  }
}

const lstat = (path: string): Stats | null => fs(() => lstatSync(path));

/** What `dir` is once it was created with `mode` unless something was there. */
function made(dir: string, mode: number): Stats | null {
  fs(() => mkdirSync(dir, { recursive: true, mode }));
  return lstat(dir);
}

/**
 * The folder `path` under `base`, each part of it a real folder and no symlink. A missing part is
 * created with `mode` when that is given; else the answer is null.
 */
function folder(base: string, path: string, mode?: number): string | null {
  let dir = base;
  for (const part of path.split("/")) {
    dir = join(dir, part);
    const stats = mode === undefined ? lstat(dir) : made(dir, mode);
    if (stats === null) return null;
    if (!stats.isDirectory()) throw new StorageRefusal();
  }
  return dir;
}

/** The text of the regular file `file`, never read through a symlink; null when it is not there. */
function readRegular(file: string, limit = Infinity): string | null {
  const stats = lstat(file);
  if (stats === null) return null;
  if (!stats.isFile() || stats.size > limit) throw new StorageRefusal();
  return fs(() => {
    const fd = openSync(file, READ);
    try {
      return readFileSync(fd, "utf8");
    } finally {
      closeSync(fd);
    }
  });
}

/** Appends `text` to the regular file `file`, created when missing, never through a symlink. */
function appendRegular(file: string, text: string): void {
  if (lstat(file)?.isFile() === false) throw new StorageRefusal();
  const fd = fs(() => openSync(file, APPEND, 0o666));
  if (fd === null) throw new StorageRefusal();
  try {
    fs(() => {
      appendFileSync(fd, text);
    });
  } finally {
    closeSync(fd);
  }
}

/** The key of everything `context` stages: one work tree on one instance of one ticket branch. */
function bindingOf({ root, branch, instance, issue }: WorkContext): string {
  const bound = JSON.stringify([root, branch, instance, issue]);
  return createHash("sha256").update(bound).digest("hex");
}

/** A staged file's first line: its binding, and whether the policy kept usage local at capture. */
function bindingLine(binding: string, usage: "commit" | "local"): string {
  return JSON.stringify({ binding, usage });
}

/** `call` as the usage-file line of `issue`; null when it is no valid call. */
function callLine(call: AdvisoryCall, issue: number): string | null {
  try {
    return advisoryUsageLine({ ...call, schema: 2, issue });
  } catch (error) {
    if (!(error instanceof UsageFileError)) throw error;
    return null;
  }
}

/**
 * Makes `text` the file `dir/name` in one step, so no reader ever sees a part of it, and never
 * replaces a file: an equal one is the same call staged again, another one keeps its place.
 */
function publish(dir: string, name: string, text: string): StageOutcome {
  const file = join(dir, name);
  const draft = join(dir, `${name}.${randomUUID()}.tmp`);
  fs(() => {
    writeFileSync(draft, text, { flag: "wx", mode: 0o600 });
  });
  try {
    const linked = fs(() => {
      linkSync(draft, file);
      return true;
    }, "EEXIST");
    if (linked === true) return "staged";
    return readRegular(file, MAX_RECORD_BYTES) === text ? "staged" : "conflict";
  } finally {
    fs(() => {
      unlinkSync(draft);
    });
  }
}

/**
 * Stages `call` for the ticket of `context`: one private file per call ID in the folder of the
 * context's binding under the state root's usage cache. The ticket is the context's, whatever
 * `call` holds. Touches no usage file, no evidence and nothing outside that folder.
 */
export function stagePending(context: WorkContext, call: AdvisoryCall): StageOutcome {
  const line = callLine(call, context.issue);
  if (line === null) return "invalid";
  const binding = bindingOf(context);
  const text = `${bindingLine(binding, context.local ? "local" : "commit")}\n${line}`;
  try {
    const cache = folder(context.state, dirname(localUsagePath(context.issue)), 0o777);
    const dir = cache === null ? null : folder(cache, `${PENDING}/${binding}`, 0o700);
    return dir === null ? "failed" : publish(dir, `${call.callId}.json`, text);
  } catch (error) {
    if (!(error instanceof StorageRefusal)) throw error;
    return "failed";
  }
}

/** A staged call that is what `stagePending` writes for the importing context. */
interface Staged {
  readonly file: string;
  readonly call: AdvisoryUsage;
  /** The call's canonical usage-file line, built from the validated call. */
  readonly line: string;
  /** It goes to the local usage file: local at capture or local now. */
  readonly local: boolean;
}

type Verdict = Staged | "invalid" | "window" | "gone";

/** The one call of the line `raw` when the usage reader accepts it for `issue`. */
function callOf(raw: string, issue: number): AdvisoryUsage | null {
  try {
    const { sessions, calls } = parseUsageRecords(raw, issue);
    return sessions.length === 0 && calls.length === 1 ? (calls[0] ?? null) : null;
  } catch (error) {
    if (!(error instanceof UsageFileError)) throw error;
    return null;
  }
}

/** The call of a staged file's `text` when the file is byte for byte one of `context`. */
function recordOf(text: string, context: WorkContext): Omit<Staged, "file"> | null {
  const [head, raw, end, ...rest] = text.split("\n");
  if (raw === undefined || end !== "" || rest.length > 0) return null;
  const binding = bindingOf(context);
  const usage = (["commit", "local"] as const).find((kind) => head === bindingLine(binding, kind));
  const call = usage === undefined ? null : callOf(raw, context.issue);
  if (call === null) return null;
  const line = advisoryUsageLine(call);
  return line === `${raw}\n` ? { call, line, local: usage === "local" || context.local } : null;
}

function verdictOf(dir: string, entry: Dirent, context: WorkContext, since: Date): Verdict {
  if (!entry.isFile()) return "invalid";
  try {
    const file = join(dir, entry.name);
    const text = readRegular(file, MAX_RECORD_BYTES);
    if (text === null) return "gone";
    const record = recordOf(text, context);
    if (record === null || `${record.call.callId}.json` !== entry.name) return "invalid";
    return Date.parse(record.call.at) < since.getTime() ? "window" : { file, ...record };
  } catch (error) {
    if (!(error instanceof StorageRefusal)) throw error;
    return "invalid";
  }
}

/** One usage file of the ticket: the calls it holds, each as its canonical line. */
interface Ledger {
  readonly path: string;
  readonly local: boolean;
  readonly text: string;
  readonly calls: ReadonlyMap<string, string>;
}

/** The usage file at `path` under the state root; null when it is invalid, foreign or unsafe. */
function ledgerOf(context: WorkContext, path: string, local: boolean): Ledger | null {
  try {
    const dir = folder(context.state, dirname(path));
    const text = dir === null ? "" : (readRegular(join(context.state, path)) ?? "");
    const { calls } = parseUsageRecords(text, context.issue);
    const lines = calls.map((call) => [call.callId, advisoryUsageLine(call)] as const);
    return { path, local, text, calls: new Map(lines) };
  } catch (error) {
    if (!(error instanceof UsageFileError) && !(error instanceof StorageRefusal)) throw error;
    return null;
  }
}

type Report = { [Key in keyof PendingImport]: string[] };

const counted = (count: number): string =>
  `${String(count)} pending advisory call${count === 1 ? "" : "s"}`;

/** `path` as `usage record` names a usage file: relative in the work tree, absolute in a local folder. */
function named(context: WorkContext, path: string): string {
  return context.state === context.root ? path : join(context.state, path);
}

/** Whether both usage files lack the call (`new`), hold it as staged (`known`) or hold other data under its ID. */
function settle(staged: Staged, ledgers: readonly Ledger[]): "new" | "known" | "conflict" {
  const recorded = ledgers.flatMap((ledger) => ledger.calls.get(staged.call.callId) ?? []);
  if (recorded.some((line) => line !== staged.line)) return "conflict";
  return recorded.length > 0 ? "known" : "new";
}

function retire(staged: readonly Staged[]): void {
  for (const { file } of staged) {
    fs(() => {
      unlinkSync(file);
    });
  }
}

/** Appends `fresh` to `ledger` in one write, then retires them; a refused write retires nothing. */
function append(context: WorkContext, ledger: Ledger, fresh: readonly Staged[], report: Report) {
  const name = named(context, ledger.path);
  try {
    if (folder(context.state, dirname(ledger.path), 0o777) === null) throw new StorageRefusal();
    const separator = ledger.text === "" || ledger.text.endsWith("\n") ? "" : "\n";
    const lines = fresh.map(({ line }) => line).join("");
    appendRegular(join(context.state, ledger.path), separator + lines);
  } catch (error) {
    if (!(error instanceof StorageRefusal)) throw error;
    report.failed.push(
      `usage record: ${counted(fresh.length)} not imported: ${name} cannot be appended to\n`,
    );
    return;
  }
  const count = `${String(fresh.length)} advisory call${fresh.length === 1 ? "" : "s"}`;
  report.stdout.push(`usage record: ${count} imported into ${name}\n`);
  retire(fresh);
}

/** Accounts for the readable calls: appends the new ones, retires them and those already recorded. */
function account(context: WorkContext, ready: readonly Staged[], report: Report): void {
  const paths = [evidenceUsagePath(context.issue), localUsagePath(context.issue)] as const;
  const ledgers = paths.flatMap((path, index) => ledgerOf(context, path, index === 1) ?? []);
  if (ledgers.length < paths.length) {
    const bad = paths.find((path) => !ledgers.some((ledger) => ledger.path === path)) ?? paths[0];
    report.failed.push(
      `usage record: ${counted(ready.length)} not imported: ${named(context, bad)} is no usage file to check them against\n`,
    );
    return;
  }
  const settled = ready.map((staged) => ({ staged, state: settle(staged, ledgers) }));
  const of = (state: string) => settled.filter((entry) => entry.state === state);
  const conflicts = of("conflict").length;
  if (conflicts > 0) {
    report.failed.push(
      `usage record: ${counted(conflicts)} refused: the call ID is recorded with other data\n`,
    );
  }
  retire(of("known").map(({ staged }) => staged));
  for (const ledger of ledgers) {
    const fresh = of("new").flatMap(({ staged }) => (staged.local === ledger.local ? staged : []));
    if (fresh.length > 0) append(context, ledger, fresh, report);
  }
}

/** Reads what is staged in `dir`, oldest call first, and reports what it leaves there. */
function readStaged(dir: string, context: WorkContext, since: Date, report: Report): Staged[] {
  const entries = fs(() => readdirSync(dir, { withFileTypes: true })) ?? [];
  const verdicts = entries
    .filter((entry) => RECORD.test(entry.name))
    .map((entry) => verdictOf(dir, entry, context, since));
  const count = (kind: Verdict) => verdicts.filter((verdict) => verdict === kind).length;
  if (count("window") > 0) {
    report.warnings.push(
      `usage record: ${counted(count("window"))} from before the recording window left staged\n`,
    );
  }
  if (count("invalid") > 0) {
    report.failed.push(
      `usage record: ${counted(count("invalid"))} refused: not staged as this ticket branch stages a call\n`,
    );
  }
  const ready = verdicts.filter((verdict) => typeof verdict === "object");
  const key = ({ call }: Staged) => `${call.at} ${call.callId}`;
  return ready.sort((a, b) => (key(a) < key(b) ? -1 : 1));
}

/**
 * Imports the calls the work context `context` staged and that were dispatched at or after
 * `since`: each call the ticket's usage files do not hold yet is appended once, as the line of
 * its validated fields, to the evidence bundle's usage file, or to the local one when the policy
 * kept usage local at its capture or does now. A staged file is removed only once its call is in
 * a usage file; a call recorded under its ID with the same data (an import that ended before the
 * removal) adds no line. What another work tree, ticket or branch instance staged is not read,
 * and what is no staged call of this context stays where it is and is counted in `failed`.
 */
export function importPending(context: WorkContext, since: Date): PendingImport {
  const report: Report = { stdout: [], warnings: [], failed: [] };
  const cache = dirname(localUsagePath(context.issue));
  const path = `${cache}/${PENDING}/${bindingOf(context)}`;
  if (!existsSync(join(context.state, path))) return report;
  try {
    const dir = folder(context.state, path);
    const ready = dir === null ? [] : readStaged(dir, context, since, report);
    if (ready.length > 0) account(context, ready, report);
  } catch (error) {
    if (!(error instanceof StorageRefusal)) throw error;
    report.failed.push(
      "usage record: pending advisory calls not imported: their folder cannot be used safely\n",
    );
  }
  return report;
}
