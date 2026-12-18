import {
  appendFileSync,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
} from "node:fs";
import { join } from "node:path";
import { evidenceRoundsPath, roundsLine } from "@aletha/core";
import type { RoundsLine } from "@aletha/core";

// A link or FIFO put at the destination between inspection and open must not redirect or hang a hook.
const FLAGS =
  constants.O_WRONLY |
  constants.O_CREAT |
  constants.O_APPEND |
  constants.O_NOFOLLOW |
  constants.O_NONBLOCK;

/** Create one folder at a time: never create a ticket folder through a link in the checkout. */
function ensureFolders(root: string, path: string): void {
  let dir = root;
  for (const part of path.split("/").slice(0, -1)) {
    dir = join(dir, part);
    mkdirSync(dir, { recursive: true });
    if (!lstatSync(dir).isDirectory()) throw new Error(`${dir} is not a real directory`);
  }
}

/** Append one validated line to a regular file with no other links under the state root. */
export function appendRound(root: string, issue: number, round: RoundsLine): void {
  const line = roundsLine(round);
  const path = evidenceRoundsPath(issue);
  ensureFolders(root, path);
  const file = join(root, path);
  const prior = lstatSync(file, { throwIfNoEntry: false });
  // Leave directories to openSync's EISDIR diagnostic; don't open devices or follow links.
  if (prior && !prior.isFile() && !prior.isDirectory())
    throw new Error(`${path} is not a regular file`);
  const fd = openSync(file, FLAGS);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1) throw new Error(`${path} is not a single regular file`);
    appendFileSync(fd, line);
  } finally {
    closeSync(fd);
  }
}
