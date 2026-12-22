// How a `correct` command makes a new private file in the corrections cache: the capture of
// `correct fetch --with-review-context` (#1135) and the session of `correct session`. New,
// untracked, git-ignored, owner-only, never through a link, whole or not at all.
// docs/architecture/correction-github.md, "Private review-context capture".
import { randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { CORRECTION_SNAPSHOT_PATH } from "@aletha/core";
import type { Git } from "./screen-access.ts";

/** The private corrections cache, relative to the repository root; git ignores `.aletha/.cache/`. */
export const PRIVATE_CACHE = dirname(CORRECTION_SNAPSHOT_PATH);

/** The checked new file: its absolute path, the folders to make, its folder's real path. */
export interface PrivateFile {
  readonly path: string;
  readonly create: readonly string[];
  readonly folder: string;
}

/** The `UnsafePath` of a path where something is already: a private file replaces nothing. */
export const EXISTS = "exists";

/** Why a path is no place for a private file; `why` reads after the path's name. */
export class UnsafePath extends Error {
  readonly why: string;

  constructor(why: string) {
    super(why);
    this.why = why;
  }
}

/** Why a private file was not written: its folder was swapped, or the error's code. */
export class PrivateWriteFailure extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

/** The `PrivateWriteFailure` of a folder that is no longer the one checked. */
export const FOLDER_MOVED = "FOLDER_MOVED";

/**
 * The folders on the way from `top` to the parent of `rel` that do not exist yet; refuses a link
 * or a file on the way, so no alias can lead the file elsewhere.
 */
function missingFolders(top: string, rel: string): string[] {
  const create: string[] = [];
  let at = top;
  for (const part of rel.split("/").slice(0, -1)) {
    at = join(at, part);
    const entry = create.length > 0 ? undefined : lstatSync(at, { throwIfNoEntry: false });
    if (entry === undefined) create.push(at);
    else if (entry.isSymbolicLink()) {
      throw new UnsafePath(`has a symbolic link in its path (${part})`);
    } else if (!entry.isDirectory()) throw new UnsafePath(`has a file in its path (${part})`);
  }
  return create;
}

/**
 * `out` (from `cwd`) checked as a new private file of the work tree `top`, in this order: no `..`
 * segment, under the private corrections cache, not the metadata snapshot's default path, no link
 * or file on the way, not tracked, git-ignored, and not there at all (no file, link or folder).
 */
export function privateFile(
  { top, git }: { readonly top: string; readonly git: Git },
  out: string,
  cwd: string,
): PrivateFile {
  if (out.split(/[\\/]/).includes("..")) throw new UnsafePath("has a .. segment");
  const path = resolve(cwd, out);
  const rel = relative(top, path).split(sep).join("/");
  if (!rel.startsWith(`${PRIVATE_CACHE}/`)) {
    throw new UnsafePath(`is not under ${PRIVATE_CACHE}/ of the repository`);
  }
  if (rel.toLowerCase() === CORRECTION_SNAPSHOT_PATH.toLowerCase()) {
    throw new UnsafePath("is the metadata snapshot's default path");
  }
  const create = missingFolders(top, rel);
  if (git(["ls-files", "--error-unmatch", "--", `:(literal)${rel}`]).status !== 1) {
    throw new UnsafePath("is tracked by git");
  }
  if (git(["check-ignore", "-q", "--no-index", "--", rel]).status !== 0) {
    throw new UnsafePath("is not git-ignored");
  }
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (entry?.isSymbolicLink() === true) throw new UnsafePath("is a symbolic link");
  if (entry !== undefined) throw new UnsafePath(EXISTS);
  return { path, create, folder: join(realpathSync(top), dirname(rel)) };
}

/** `text` in a new owner-only temp file `temp`, synced; its device and inode. */
function writeTemp(temp: string, text: string): string {
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW;
  const fd = openSync(temp, flags, 0o600);
  try {
    fchmodSync(fd, 0o600);
    writeFileSync(fd, text);
    fsyncSync(fd);
    const { dev, ino } = fstatSync(fd);
    return `${String(dev)}:${String(ino)}`;
  } finally {
    closeSync(fd);
  }
}

/** Syncs the folder `path`, so a link made in it survives a crash. */
function syncFolder(path: string): void {
  const fd = openSync(path, constants.O_RDONLY);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/**
 * Links the temp file `temp` holding `text` to `file`, never over anything, while the folder is
 * the one checked before: a swap detected right before the write is refused, and one detected
 * after the link removes that link (same device and inode). Node has no `openat`, so a swap undone
 * between the two checks goes unseen.
 */
function linkInto(file: PrivateFile, temp: string, text: string): void {
  const folder = dirname(file.path);
  if (realpathSync(folder) !== file.folder) throw new PrivateWriteFailure(FOLDER_MOVED);
  const written = writeTemp(temp, text);
  linkSync(temp, file.path);
  if (realpathSync(folder) !== file.folder) {
    const linked = lstatSync(file.path, { throwIfNoEntry: false });
    if (`${String(linked?.dev)}:${String(linked?.ino)}` === written) rmSync(file.path);
    throw new PrivateWriteFailure(FOLDER_MOVED);
  }
  syncFolder(folder);
}

/**
 * Publishes `text` at `file` whole or not at all: missing folders are made owner-only, the text
 * goes to an owner-only temp file beside it, which is hard-linked to the destination (failing if
 * anything is there by then) and removed. A failure leaves no temp file and no destination, and
 * its `PrivateWriteFailure` names the error's code, never a path or text. Only a process killed in
 * between can leave the owner-only temp file `.<name>.<hex>.tmp` beside the destination.
 */
export function publishPrivate(file: PrivateFile, text: string): void {
  const folder = dirname(file.path);
  const temp = join(folder, `.${basename(file.path)}.${randomBytes(8).toString("hex")}.tmp`);
  try {
    for (const dir of file.create) mkdirSync(dir, { mode: 0o700 });
    linkInto(file, temp, text);
  } catch (error) {
    if (error instanceof PrivateWriteFailure) throw error;
    throw new PrivateWriteFailure((error as NodeJS.ErrnoException).code ?? "an error");
  } finally {
    rmSync(temp, { force: true });
  }
}
