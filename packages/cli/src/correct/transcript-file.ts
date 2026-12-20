// The private session file of L-4 (#1149): one already normalized session (#1145) that the caller
// names by its basename in the private corrections cache. It is checked in place, opened once
// without following a link, checked again as the object opened, read within the cap of #1145 and
// parsed whole. Nothing here writes, copies, deletes or opens it again, or opens anything it
// names; no refusal quotes its name, path, text or an error message.
// docs/architecture/correction-loop.md, "Private session input".
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import type { Stats } from "node:fs";
import { dirname, join } from "node:path";
import {
  CORRECTION_SNAPSHOT_PATH,
  TRANSCRIPT_MAX_BYTES,
  TranscriptSessionError,
  parseTranscriptSession,
} from "@aletha/core";
import type { TranscriptSession } from "@aletha/core";
import type { Git, ScreenRefusal } from "./screen-access.ts";

/** The private corrections cache, relative to the work tree; git ignores `.aletha/.cache/`. */
export const SESSION_FOLDER = dirname(CORRECTION_SNAPSHOT_PATH);

/** One basename ending in `.json`: no separator, scheme, `~`, `-`, leading dot or traversal. */
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,122}\.json$/;

const NAME_FIX = `name one session file in ${SESSION_FOLDER}/ by its basename, ending in .json`;
const FILE_FIX = `keep the session an untracked, git-ignored regular file in ${SESSION_FOLDER}/ with one name, no link on its way, owned by you and chmod 600`;
const AGAIN_FIX = "run again once nothing writes the session file";

/** A refusal's reason and fix: fixed texts. */
type Reason = readonly [string, string];

const REFUSED = {
  unnamed: ["no session named", NAME_FIX],
  name: ["the session is not named by one basename ending in .json", NAME_FIX],
  folder: [`${SESSION_FOLDER}/ is missing, a link or has a link on its way`, FILE_FIX],
  tracked: ["the session file is tracked by git", FILE_FIX],
  ignored: ["the session file is not git-ignored", FILE_FIX],
  missing: ["the session file is missing", NAME_FIX],
  link: ["the session file is a symbolic link", FILE_FIX],
  special: ["the session file is not a regular file", FILE_FIX],
  hardlink: ["the session file has more than one name", FILE_FIX],
  shared: ["the session file is not owner-only", FILE_FIX],
  changed: ["the session file changed while it was opened or read", AGAIN_FIX],
  unreadable: ["the session file cannot be read", FILE_FIX],
  size: [
    `the session file takes more than ${String(TRANSCRIPT_MAX_BYTES)} bytes`,
    "split the conversation into sessions within the limit",
  ],
  utf8: ["the session file is not valid UTF-8", "write the session as UTF-8 JSON"],
  invalid: [
    "the session file is not a valid normalized session",
    'write it in the format of docs/architecture/correction-loop.md, "Normalized session input"',
  ],
} as const satisfies Record<string, Reason>;

const refusal = ([refused, fix]: Reason): ScreenRefusal => ({ refused, fix });

/** Strict UTF-8: an invalid sequence throws; a byte order mark is kept, so JSON refuses it. */
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** `name` when it names a session, a basename ending in `.json`; else why not. */
export function sessionName(name: string | undefined): string | ScreenRefusal {
  if (name === undefined || name === "") return refusal(REFUSED.unnamed);
  return NAME.test(name) ? name : refusal(REFUSED.name);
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

/** Why `rel` is no private place: a folder on the way, tracked by git or not ignored. */
function placeRefusal(top: string, git: Git, rel: string): Reason | null {
  if (!realFolders(top)) return REFUSED.folder;
  if (git(["ls-files", "--error-unmatch", "--", `:(literal)${rel}`]).status !== 1) {
    return REFUSED.tracked;
  }
  return git(["check-ignore", "-q", "--no-index", "--", rel]).status === 0 ? null : REFUSED.ignored;
}

/** Why `entry` is no private session: missing, a link, special, linked twice or shared. */
function fileRefusal(entry: Stats | undefined): Reason | null {
  if (entry === undefined) return REFUSED.missing;
  if (entry.isSymbolicLink()) return REFUSED.link;
  if (!entry.isFile()) return REFUSED.special;
  if (entry.nlink !== 1) return REFUSED.hardlink;
  const own = entry.uid === process.getuid?.() && (entry.mode & 0o077) === 0;
  return own ? null : REFUSED.shared;
}

/** At most `TRANSCRIPT_MAX_BYTES` bytes of `fd` up to its end; null once one more is there. */
function bounded(fd: number): Buffer | null {
  const buffer = Buffer.alloc(TRANSCRIPT_MAX_BYTES + 1);
  let size = 0;
  let read = -1;
  while (read !== 0 && size <= TRANSCRIPT_MAX_BYTES) {
    read = readSync(fd, buffer, size, buffer.length - size, null);
    size += read;
  }
  return size > TRANSCRIPT_MAX_BYTES ? null : buffer.subarray(0, size);
}

/**
 * The bytes of `path`, opened once without following a link and checked to be the object
 * `entry` describes, the same private regular file, unchanged while it was read.
 */
function openedBytes(path: string, entry: Stats): Buffer | Reason {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = fstatSync(fd);
    if (opened.dev !== entry.dev || opened.ino !== entry.ino) return REFUSED.changed;
    const refused = fileRefusal(opened);
    if (refused !== null) return refused;
    const bytes = bounded(fd);
    if (bytes === null) return REFUSED.size;
    const after = fstatSync(fd);
    const same = after.size === bytes.length && after.mtimeMs === opened.mtimeMs;
    return same ? bytes : REFUSED.changed;
  } finally {
    closeSync(fd);
  }
}

/** The session the bytes hold, decoded as strict UTF-8 and parsed whole; or why not. */
function parsed(bytes: Uint8Array): TranscriptSession | ScreenRefusal {
  let text: string;
  try {
    text = UTF8.decode(bytes);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    return refusal(REFUSED.utf8);
  }
  try {
    return parseTranscriptSession(text);
  } catch (error) {
    if (!(error instanceof TranscriptSessionError)) throw error;
    return refusal(REFUSED.invalid);
  }
}

/**
 * The session `name` (checked by `sessionName`) in the private cache of the work tree `top`,
 * checked in this order: each folder on the way a folder, not a link; the file not tracked and
 * git-ignored; there, no link, a regular file with one name, owned by this user and owner-only;
 * opened without following a link as that same object, still so; at most `TRANSCRIPT_MAX_BYTES`
 * bytes, unchanged while read; strict UTF-8; one valid normalized session. A failing file system
 * call is a refusal too.
 */
export function readSession(
  top: string,
  git: Git,
  name: string,
): TranscriptSession | ScreenRefusal {
  const rel = `${SESSION_FOLDER}/${name}`;
  const path = join(top, rel);
  try {
    const place = placeRefusal(top, git, rel);
    if (place !== null) return refusal(place);
    const entry = lstatSync(path, { throwIfNoEntry: false });
    const file = fileRefusal(entry);
    if (file !== null || entry === undefined) return refusal(file ?? REFUSED.missing);
    const bytes = openedBytes(path, entry);
    return Buffer.isBuffer(bytes) ? parsed(bytes) : refusal(bytes);
  } catch (error) {
    const code = error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
    if (code === undefined) throw error;
    return refusal(REFUSED.unreadable);
  }
}
