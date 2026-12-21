// The private files of L-4: one already normalized session (#1149, #1145), or the labels or
// recordings of a replay (#1152), that the caller names by its basename in the private corrections
// cache. It is checked in place, opened once without following a link, checked again as the object
// opened, read within a cap and, a session, parsed whole. Nothing here writes, copies, deletes or
// opens it again, or opens anything it names; no refusal quotes its name, path, text or an error
// message.
// docs/architecture/correction-loop.md, "Private session input".
import { closeSync, fstatSync, lstatSync } from "node:fs";
import type { Stats } from "node:fs";
import { dirname, join } from "node:path";
import {
  CORRECTION_SNAPSHOT_PATH,
  TRANSCRIPT_MAX_BYTES,
  TranscriptSessionError,
  parseTranscriptSession,
} from "@aletha/core";
import type { TranscriptSession } from "@aletha/core";
import { boundedRead, fsFailure, openNoFollow } from "./screen-access.ts";
import type { Git, ScreenRefusal } from "./screen-access.ts";

/** The private corrections cache, relative to the work tree; git ignores `.aletha/.cache/`. */
export const SESSION_FOLDER = dirname(CORRECTION_SNAPSHOT_PATH);

/** One basename ending in `.json`: no separator, scheme, `~`, `-`, leading dot or traversal. */
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,122}\.json$/;

/** What a private file is to its reader: the word each refusal names it by. */
export type PrivateKind = "session" | "labels" | "recordings";

/** The most bytes of a file of another kind than a session: every reply of a long replay fits. */
const REPLAY_MAX_BYTES = 16_777_216;

/** A refusal's reason and fix: fixed texts. */
type Reason = readonly [string, string];

type Fault =
  | "unnamed"
  | "name"
  | "folder"
  | "tracked"
  | "ignored"
  | "missing"
  | "link"
  | "special"
  | "hardlink"
  | "shared"
  | "changed"
  | "unreadable"
  | "size"
  | "utf8";

const maxBytes = (kind: PrivateKind): number =>
  kind === "session" ? TRANSCRIPT_MAX_BYTES : REPLAY_MAX_BYTES;

/** The refusals of a file of `kind`. */
function faults(kind: PrivateKind): Readonly<Record<Fault, Reason>> {
  const the = `the ${kind} file`;
  const noun = kind === "session" ? kind : `${kind} file`;
  const nameFix = `name one ${kind} file in ${SESSION_FOLDER}/ by its basename, ending in .json`;
  const fileFix = `keep the ${noun} an untracked, git-ignored regular file in ${SESSION_FOLDER}/ with one name, no link on its way, owned by you and chmod 600`;
  const againFix = `run again once nothing writes the ${kind} file`;
  return {
    unnamed: [`no ${noun} named`, nameFix],
    name: [`the ${noun} is not named by one basename ending in .json`, nameFix],
    folder: [`${SESSION_FOLDER}/ is missing, a link or has a link on its way`, fileFix],
    tracked: [`${the} is tracked by git`, fileFix],
    ignored: [`${the} is not git-ignored`, fileFix],
    missing: [`${the} is missing`, nameFix],
    link: [`${the} is a symbolic link`, fileFix],
    special: [`${the} is not a regular file`, fileFix],
    hardlink: [`${the} has more than one name`, fileFix],
    shared: [`${the} is not owner-only`, fileFix],
    changed: [`${the} changed while it was opened or read`, againFix],
    unreadable: [`${the} cannot be read`, fileFix],
    size: [
      `${the} takes more than ${String(maxBytes(kind))} bytes`,
      kind === "session"
        ? "split the conversation into sessions within the limit"
        : "replay fewer sessions at once",
    ],
    utf8: [`${the} is not valid UTF-8`, `write the ${noun} as UTF-8 JSON`],
  };
}

const INVALID_SESSION: Reason = [
  "the session file is not a valid normalized session",
  'write it in the format of docs/architecture/correction-loop.md, "Normalized session input"',
];

const refusal = ([refused, fix]: Reason): ScreenRefusal => ({ refused, fix });

/** Strict UTF-8: an invalid sequence throws; a byte order mark is kept, so JSON refuses it. */
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** `name` when it names a private file of `kind`, a basename ending in `.json`; else why not. */
export function privateName(name: unknown, kind: PrivateKind): string | ScreenRefusal {
  if (name === undefined || name === "") return refusal(faults(kind).unnamed);
  return typeof name === "string" && NAME.test(name) ? name : refusal(faults(kind).name);
}

/** Whether each folder from `top` down to the private cache is a folder, not a link. */
function realFolders(top: string): boolean {
  let at = top;
  for (const part of SESSION_FOLDER.split("/")) {
    at = join(at, part);
    if (lstatSync(at, { throwIfNoEntry: false })?.isDirectory() !== true) return false;
  }
  return true;
}

/**
 * Why `rel` is no private place: a folder on the way, tracked by git in any case (on a
 * case-insensitive file system another case names the same file) or not ignored.
 */
function placeFault(top: string, git: Git, rel: string): Fault | null {
  if (!realFolders(top)) return "folder";
  if (git(["ls-files", "--error-unmatch", "--", `:(literal,icase)${rel}`]).status !== 1) {
    return "tracked";
  }
  return git(["check-ignore", "-q", "--no-index", "--", rel]).status === 0 ? null : "ignored";
}

/** Why `entry` is no private file: missing, a link, special, linked twice or shared. */
function fileFault(entry: Stats | undefined): Fault | null {
  if (entry === undefined) return "missing";
  if (entry.isSymbolicLink()) return "link";
  if (!entry.isFile()) return "special";
  if (entry.nlink !== 1) return "hardlink";
  const own = entry.uid === process.getuid?.() && (entry.mode & 0o077) === 0;
  return own ? null : "shared";
}

/**
 * At most `cap` bytes of `path`, opened once without following a link and checked to be the
 * object `entry` describes, the same private regular file, unchanged while it was read.
 */
function openedBytes(path: string, entry: Stats, cap: number): Buffer | Fault {
  const fd = openNoFollow(path);
  try {
    const opened = fstatSync(fd);
    if (opened.dev !== entry.dev || opened.ino !== entry.ino) return "changed";
    const fault = fileFault(opened);
    if (fault !== null) return fault;
    const bytes = boundedRead(fd, cap);
    if (bytes === null) return "size";
    const after = fstatSync(fd);
    const same = after.size === bytes.length && after.mtimeMs === opened.mtimeMs;
    return same ? bytes : "changed";
  } finally {
    closeSync(fd);
  }
}

/** The bytes of the private file `name` of `kind`, or its first fault. */
function privateBytes(top: string, git: Git, name: string, kind: PrivateKind): Buffer | Fault {
  const rel = `${SESSION_FOLDER}/${name}`;
  const path = join(top, rel);
  try {
    const place = placeFault(top, git, rel);
    if (place !== null) return place;
    const entry = lstatSync(path, { throwIfNoEntry: false });
    const fault = fileFault(entry);
    if (fault !== null || entry === undefined) return fault ?? "missing";
    return openedBytes(path, entry, maxBytes(kind));
  } catch (error) {
    if (!fsFailure(error)) throw error;
    return "unreadable";
  }
}

/**
 * The text of the file `name` (checked by `privateName`) in the private cache of the work tree
 * `top`, checked in this order: each folder on the way a folder, not a link; the file not tracked
 * and git-ignored; there, no link, a regular file with one name, owned by this user and
 * owner-only; opened without following a link as that same object, still so; within the bytes of
 * its `kind`, unchanged while read; strict UTF-8. A failing file system call is a refusal too.
 */
export function readPrivate(
  top: string,
  git: Git,
  name: string,
  kind: PrivateKind,
): { readonly text: string } | ScreenRefusal {
  const bytes = privateBytes(top, git, name, kind);
  if (!Buffer.isBuffer(bytes)) return refusal(faults(kind)[bytes]);
  try {
    return { text: UTF8.decode(bytes) };
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    return refusal(faults(kind).utf8);
  }
}

/** The private session `name`: `readPrivate`, then one valid normalized session, parsed whole. */
export function readSession(
  top: string,
  git: Git,
  name: string,
): TranscriptSession | ScreenRefusal {
  const read = readPrivate(top, git, name, "session");
  if ("refused" in read) return read;
  try {
    return parseTranscriptSession(read.text);
  } catch (error) {
    if (!(error instanceof TranscriptSessionError)) throw error;
    return refusal(INVALID_SESSION);
  }
}
