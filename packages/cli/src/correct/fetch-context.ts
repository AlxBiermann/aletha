// `aletha correct fetch --with-review-context --out <new file>` (L-1, #1135): the explicit private
// capture of the screening snapshot (schema 2, #1130), which adds to the metadata snapshot the
// text and diff hunk of each human review thread start on an agent pull request. Only with the
// trusted opt-in (`screen-access.ts`), only into a new, untracked, git-ignored, owner-only file
// under the private corrections cache, published whole or not at all; GitHub's own messages are
// withheld, since they may quote what was asked for. Asks no decision model.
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
import {
  CORRECTION_CONTEXT_PULLS_QUERY,
  CORRECTION_CONTEXT_THREADS_QUERY,
  CORRECTION_SNAPSHOT_PATH,
  buildCorrectionScreening,
  parseContextThreadsPage,
  parseCorrectionContextPullsPage,
  serializeCorrectionScreening,
} from "@aletha/core";
import { GithubFailure, planSnapshotFetch } from "../github/index.ts";
import type { SnapshotFetchPlan } from "../github/index.ts";
import {
  CALLER,
  FetchFailure,
  built,
  clientFor,
  counts,
  defaultContext,
  fetchAndWrite,
  refuse,
} from "./fetch.ts";
import type { CorrectFetchContext, CorrectFetchOptions, FetchMode, Publisher } from "./fetch.ts";
import { screenAccess } from "./screen-access.ts";
import type { ScreenAccess } from "./screen-access.ts";

/** The private corrections cache, relative to the repository root; git ignores `.aletha/.cache/`. */
const CACHE = dirname(CORRECTION_SNAPSHOT_PATH);

/** The opt-in queries (#1130): the metadata ones plus each thread's first comment's text and hunk. */
const CONTEXT: FetchMode = {
  pullsQuery: CORRECTION_CONTEXT_PULLS_QUERY,
  threadsQuery: CORRECTION_CONTEXT_THREADS_QUERY,
  pullsPage: parseCorrectionContextPullsPage,
  threadsPage: parseContextThreadsPage,
};

/** The checked new file: its absolute path, as given, the folders to make, its folder's real path. */
interface Destination {
  readonly path: string;
  readonly shown: string;
  readonly create: readonly string[];
  readonly folder: string;
}

/** A refusal before anything is requested: `line`, then how to go on. */
function refuseFirst(line: string, fix: string): never {
  throw new FetchFailure([`${CALLER.command}: ${line}; nothing requested`, `fix: ${fix}`]);
}

/** Refuses `--out <out>` for `why`, before anything is requested. */
function unsafe(out: string, why: string): never {
  return refuseFirst(
    `--out ${out} ${why}`,
    `name a new file under ${CACHE}/ other than ${basename(CORRECTION_SNAPSHOT_PATH)}, e.g. --out ${CACHE}/review-context.json`,
  );
}

/**
 * The folders on the way from `top` to the parent of `rel` that do not exist yet; refuses a link
 * or a file on the way, so no alias can lead the file elsewhere.
 */
function missingFolders(top: string, rel: string, out: string): string[] {
  const create: string[] = [];
  let at = top;
  for (const part of rel.split("/").slice(0, -1)) {
    at = join(at, part);
    const entry = create.length > 0 ? undefined : lstatSync(at, { throwIfNoEntry: false });
    if (entry === undefined) create.push(at);
    else if (entry.isSymbolicLink()) unsafe(out, `has a symbolic link in its path (${part})`);
    else if (!entry.isDirectory()) unsafe(out, `has a file in its path (${part})`);
  }
  return create;
}

/**
 * `out` (from `cwd`) checked as a capture's destination, in this order: no `..` segment, under
 * the private corrections cache of the repository, not the metadata snapshot's default path, no
 * link or file on the way, not tracked, git-ignored, and not there at all (no file, link or
 * folder): a capture never replaces anything.
 */
function destination(access: ScreenAccess, out: string, cwd: string): Destination {
  if (out.split(/[\\/]/).includes("..")) unsafe(out, "has a .. segment");
  const path = resolve(cwd, out);
  const rel = relative(access.top, path).split(sep).join("/");
  if (!rel.startsWith(`${CACHE}/`)) unsafe(out, `is not under ${CACHE}/ of the repository`);
  if (rel.toLowerCase() === CORRECTION_SNAPSHOT_PATH.toLowerCase()) {
    unsafe(out, "is the metadata snapshot's default path");
  }
  const create = missingFolders(access.top, rel, out);
  if (access.git(["ls-files", "--error-unmatch", "--", `:(literal)${rel}`]).status !== 1) {
    unsafe(out, "is tracked by git");
  }
  if (access.git(["check-ignore", "-q", "--no-index", "--", rel]).status !== 0) {
    unsafe(out, "is not git-ignored");
  }
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (entry?.isSymbolicLink() === true) unsafe(out, "is a symbolic link");
  if (entry !== undefined) unsafe(out, "exists; a capture never replaces a file");
  const folder = join(realpathSync(access.top), dirname(rel));
  return { path, shown: out, create, folder };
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
 * Links the temp file `temp` holding `text` to `dest`, never over anything, while the
 * destination's folder is the one checked before the fetch: a swap detected right before the
 * write is refused, and one detected after the link removes that link (same device and inode).
 * Node has no `openat`, so a swap undone between the two checks goes unseen.
 */
function linkInto(dest: Destination, temp: string, text: string): void {
  const folder = dirname(dest.path);
  const moved = () => refuse(`the folder of ${dest.shown} changed while fetching; nothing written`);
  if (realpathSync(folder) !== dest.folder) moved();
  const written = writeTemp(temp, text);
  linkSync(temp, dest.path);
  if (realpathSync(folder) !== dest.folder) {
    const linked = lstatSync(dest.path, { throwIfNoEntry: false });
    if (`${String(linked?.dev)}:${String(linked?.ino)}` === written) rmSync(dest.path);
    moved();
  }
  syncFolder(folder);
}

/**
 * Publishes `text` at `dest` whole or not at all: missing folders are made owner-only, the text
 * goes to an owner-only temp file beside it, which is hard-linked to the destination (failing if
 * anything is there by then) and removed. A failure leaves no temp file and no destination; it
 * names the error's code, never a path or text. Only a process killed in between can leave the
 * owner-only temp file `.<name>.<hex>.tmp` beside the destination.
 */
function publish(dest: Destination, text: string): void {
  const folder = dirname(dest.path);
  const temp = join(folder, `.${basename(dest.path)}.${randomBytes(8).toString("hex")}.tmp`);
  try {
    for (const dir of dest.create) mkdirSync(dir, { mode: 0o700 });
    linkInto(dest, temp, text);
  } catch (error) {
    if (error instanceof FetchFailure) throw error;
    const code = (error as NodeJS.ErrnoException).code ?? "an error";
    const why =
      code === "EEXIST"
        ? "something appeared there meanwhile; a capture never replaces a file"
        : code;
    refuse(`cannot write ${dest.shown}: ${why}; nothing written`);
  } finally {
    rmSync(temp, { force: true });
  }
}

/** The screening snapshot of the fetched pulls from `since` on, published at `dest`. */
function contextPublisher(
  plan: SnapshotFetchPlan,
  access: ScreenAccess,
  dest: Destination,
): Publisher {
  const repo = `${plan.owner}/${plan.name}`;
  return {
    write: (since, pulls) => {
      const data = { repo, since, fetchedAt: plan.fetchedAt, pulls };
      const screening = built(() => buildCorrectionScreening(data, access.branchPrefix));
      publish(dest, serializeCorrectionScreening(screening));
      const contexts = String(screening.contexts.length);
      return `${counts(screening.snapshot)} with ${contexts} review contexts`;
    },
    shown: dest.shown,
    unwritten: `${dest.shown} was not made`,
    again: "run the same command again with a new --out",
    notice: `${dest.shown} is private (owner-only, git-ignored) and holds review text: remove it once screened: rm ${dest.shown}`,
  };
}

/**
 * The lines of a GitHub failure after the first request: never GitHub's message, which may quote
 * the review text asked for, only that it failed, the access needed on a 401 or 403, and how to
 * see the message without asking for text.
 */
function withheld(error: GithubFailure, since: string): string[] {
  const access = `${CALLER.command}: ${CALLER.access}`;
  return [
    `${CALLER.command}: a GitHub request of the private capture failed; its message is withheld, as it may quote review text; nothing written`,
    ...(error.lines.includes(access) ? [access] : []),
    `fix: see GitHub's message with a metadata fetch, which asks for no text: aletha correct fetch --since ${since} --out <another file>`,
  ];
}

/** What a refusal needs to know of a run: the token to blank, the requests sent. */
interface Run {
  token: string;
  sent: number;
}

/** The capture itself; every refusal is a `FetchFailure` or `GithubFailure`. */
async function capture(options: CorrectFetchOptions, context: CorrectFetchContext, run: Run) {
  const { out } = options;
  if (out === undefined) {
    refuse(`--with-review-context needs --out <a new file under ${CACHE}/>; nothing requested`);
  }
  const access = screenAccess(options, context.cwd, context.env);
  if ("refused" in access) {
    refuseFirst(`--with-review-context refused: ${access.refused}`, access.fix);
  }
  const bound = { ...options, repo: access.repo };
  const plan = planSnapshotFetch(CALLER, CORRECTION_SNAPSHOT_PATH, bound, context);
  run.token = plan.token;
  const dest = destination(access, out, context.cwd);
  const api = clientFor(plan, context);
  const publisher = contextPublisher(plan, access, dest);
  const written = await fetchAndWrite(api, plan, CONTEXT, publisher).finally(() => {
    run.sent = api.calls;
  });
  context.log(`fetched ${written} of ${access.repo} since ${plan.since}: ${dest.shown}`);
  context.log(publisher.notice ?? "");
  context.log(`${String(run.sent)} API calls`);
}

/**
 * `aletha correct fetch --with-review-context`: refuses unless `screenAccess` and `destination`
 * allow it, then fetches with the opt-in queries, pages and rate limits as the metadata fetch
 * does, and publishes the screening snapshot of the complete days only. Prints the counts, the
 * file and how to remove it; a refusal goes to `error`, with the token blanked out and GitHub's
 * messages withheld. Returns the exit code.
 */
export async function runContextCapture(
  options: CorrectFetchOptions,
  context: CorrectFetchContext = defaultContext(),
): Promise<number> {
  const run: Run = { token: "", sent: 0 };
  try {
    await capture(options, context, run);
    return 0;
  } catch (error) {
    if (!(error instanceof FetchFailure) && !(error instanceof GithubFailure)) throw error;
    const lines =
      error instanceof GithubFailure && run.sent > 0 ? withheld(error, options.since) : error.lines;
    for (const line of lines) {
      context.error(run.token === "" ? line : line.replaceAll(run.token, "***"));
    }
    return 1;
  }
}
