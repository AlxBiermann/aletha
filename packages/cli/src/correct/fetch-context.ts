// `aletha correct fetch --with-review-context --out <new file>` (L-1, #1135): the explicit private
// capture of the screening snapshot (schema 2, #1130), which adds to the metadata snapshot the
// text and diff hunk of each human review thread start on an agent pull request. Only with the
// trusted opt-in (`screen-access.ts`), only into a new, untracked, git-ignored, owner-only file
// under the private corrections cache, published whole or not at all; GitHub's own messages are
// withheld, since they may quote what was asked for. Asks no decision model.
// docs/architecture/correction-github.md, "Private review-context capture".
import { basename } from "node:path";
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
import {
  EXISTS,
  FOLDER_MOVED,
  PRIVATE_CACHE,
  PrivateWriteFailure,
  UnsafePath,
  privateFile,
  publishPrivate,
} from "./private-file.ts";
import type { PrivateFile } from "./private-file.ts";
import { screenAccess } from "./screen-access.ts";
import type { ScreenAccess } from "./screen-access.ts";

/** The opt-in queries (#1130): the metadata ones plus each thread's first comment's text and hunk. */
const CONTEXT: FetchMode = {
  pullsQuery: CORRECTION_CONTEXT_PULLS_QUERY,
  threadsQuery: CORRECTION_CONTEXT_THREADS_QUERY,
  pullsPage: parseCorrectionContextPullsPage,
  threadsPage: parseContextThreadsPage,
};

/** The checked new file, with its path as given. */
interface Destination extends PrivateFile {
  readonly shown: string;
}

/** A refusal before anything is requested: `line`, then how to go on. */
function refuseFirst(line: string, fix: string): never {
  throw new FetchFailure([`${CALLER.command}: ${line}; nothing requested`, `fix: ${fix}`]);
}

/** Refuses `--out <out>` for `why`, before anything is requested. */
function unsafe(out: string, why: string): never {
  return refuseFirst(
    `--out ${out} ${why}`,
    `name a new file under ${PRIVATE_CACHE}/ other than ${basename(CORRECTION_SNAPSHOT_PATH)}, e.g. --out ${PRIVATE_CACHE}/review-context.json`,
  );
}

/** `out` (from `cwd`) checked as a capture's destination (`privateFile`); a refusal names it. */
function destination(access: ScreenAccess, out: string, cwd: string): Destination {
  try {
    return { shown: out, ...privateFile(access, out, cwd) };
  } catch (error) {
    if (!(error instanceof UnsafePath)) throw error;
    const why = error.why === EXISTS ? "exists; a capture never replaces a file" : error.why;
    return unsafe(out, why);
  }
}

/** Publishes `text` at `dest` whole or not at all (`publishPrivate`); a refusal names the path as given. */
function publish(dest: Destination, text: string): void {
  try {
    publishPrivate(dest, text);
  } catch (error) {
    if (!(error instanceof PrivateWriteFailure)) throw error;
    if (error.code === FOLDER_MOVED) {
      refuse(`the folder of ${dest.shown} changed while fetching; nothing written`);
    }
    const why =
      error.code === "EEXIST"
        ? "something appeared there meanwhile; a capture never replaces a file"
        : error.code;
    refuse(`cannot write ${dest.shown}: ${why}; nothing written`);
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
    refuse(
      `--with-review-context needs --out <a new file under ${PRIVATE_CACHE}/>; nothing requested`,
    );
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
