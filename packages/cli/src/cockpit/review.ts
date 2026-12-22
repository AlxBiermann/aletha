import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { dataUri, renderEvidenceView, renderReviewQueue } from "@aletha/core";
import type {
  CockpitLinks,
  MediaView,
  OpenPull,
  PageMedia,
  QueueItem,
  ShownMedia,
} from "@aletha/core";
import { EvidenceFailure, embeddedMedia } from "../evidence/index.ts";
import { workTreeTop } from "../local/index.ts";
import { writePageFile } from "./files.ts";
import { CockpitFailure, cockpitContext, dayOf, guarded, queueOf } from "./repository.ts";
import { readOpenState } from "./repository.ts";
import type { CockpitContext, OpenState } from "./repository.ts";
import { sampleView } from "./sample.ts";

const COMMAND = "cockpit review";

export interface ReviewOptions {
  readonly out: string;
  readonly open?: string;
  readonly github?: string;
  readonly on?: string;
  /** Checkouts whose files may show a head's media: each only for the commit it has checked out. */
  readonly media: readonly string[];
}

const PULL_PAGE = /^pull-\d+\.html$/;
const pageOf = (number: number) => `pull-${String(number)}.html`;

/** The pages as files next to each other, for the pull requests of the queue. */
function fileLinks(items: readonly QueueItem[]): CockpitLinks {
  const numbers = new Set(items.map(({ number }) => number));
  const pull = (number: number) => (numbers.has(number) ? pageOf(number) : null);
  return { overview: null, queue: "queue.html", pull };
}

/** The commit checked out in the work tree at `root`; null when git cannot say. */
function checkedOut(root: string): string | null {
  const result = spawnSync("git", ["rev-parse", "--verify", "-q", "HEAD^{commit}"], {
    cwd: root,
    encoding: "utf8",
  });
  return result.status === 0 ? result.stdout.trim() : null;
}

/** The checkouts media may come from, by the commit each has checked out. */
export function mediaRoots(folders: readonly string[], root: string, cwd: string) {
  const roots = [root, ...folders.map((folder) => workTreeTop(resolve(cwd, folder)))];
  return new Map(
    roots.flatMap((top) => {
      const sha = checkedOut(top);
      return sha === null ? [] : [[sha, top] as const];
    }),
  );
}

/** The media of a head by run, each file read in full, or why there are none. */
export type HeadMedia =
  { readonly runs: ReadonlyMap<string, readonly PageMedia[]> } | { readonly why: string };

/**
 * The media of the head of `pull`: read from the checkout that has exactly this commit, since the
 * files are git-ignored and one of another branch may have the same name; else why there are none.
 */
export function mediaOf(
  pull: OpenPull,
  { heads }: Pick<OpenState, "heads">,
  roots: ReadonlyMap<string, string>,
): HeadMedia {
  const root = roots.get(pull.headSha);
  const head = heads.get(pull.number);
  const runs = typeof head === "object" ? head.proofs.map(({ run }) => run) : [];
  if (root === undefined) {
    const page = pull.evidencePage === null ? "" : ", or open the evidence page of CI below";
    return { why: `no checkout of this head was named (--media <checkout>)${page}` };
  }
  try {
    const { media } = embeddedMedia({ tree: root, state: root }, runs);
    return { runs: new Map([...media].map(([run, items]) => [run.id, items])) };
  } catch (error) {
    if (!(error instanceof EvidenceFailure)) throw error;
    return { why: error.message };
  }
}

/** `media` with each file in the page itself, for a page that is a file. */
function embeddedView(media: HeadMedia): MediaView {
  if ("why" in media) return media;
  const shown = [...media.runs].map(([id, items]): [string, ShownMedia[]] => [
    id,
    items.map((item) => ({ ...item, src: dataUri(item) })),
  ]);
  return { needs: "embedded", runs: new Map(shown) };
}

/** What the clone and the snapshot say about the pull request of `item`. */
export function viewedPull({ open, heads }: OpenState, { number }: QueueItem) {
  const pull = open.pulls.find((candidate) => candidate.number === number);
  if (pull === undefined) throw new Error(`cockpit: #${String(number)} is not in the snapshot`);
  const said = heads.get(number);
  return { pull, head: typeof said === "object" ? said : null };
}

/** The evidence view of `item` as HTML, with its media in it. */
function evidenceView(
  state: OpenState,
  item: QueueItem,
  links: CockpitLinks,
  roots: ReadonlyMap<string, string>,
): string {
  const { open, policy } = state;
  const { pull, head } = viewedPull(state, item);
  const media = embeddedView(mediaOf(pull, state, roots));
  return renderEvidenceView({ open, pull, item, head, policy, media, links });
}

/** Removes the views of an earlier run from `folder`: one of a merged pull request would mislead. */
function removeOldViews(folder: string): void {
  if (!existsSync(folder)) return;
  for (const name of readdirSync(folder)) {
    if (PULL_PAGE.test(name)) rmSync(join(folder, name), { force: true });
  }
}

/**
 * `aletha cockpit review --out <folder>`: writes `queue.html` and one evidence view per pull request
 * of the queue. Offline; serves nothing and approves nothing. Returns the exit code.
 */
export function runReview(options: ReviewOptions, context: CockpitContext = cockpitContext()) {
  return guarded(context, () => {
    const on = dayOf(COMMAND, options.on, context);
    const state = readOpenState(COMMAND, options.open, context);
    const items = queueOf(state, on);
    const links = fileLinks(items);
    const roots = mediaRoots(options.media, state.root, context.cwd);
    const views = items.map((item) => [
      pageOf(item.number),
      evidenceView(state, item, links, roots),
    ]);
    const samples = sampleView(on, options.github, context.cwd);
    const { repo, url, fetchedAt } = state.open;
    const queue = renderReviewQueue({ repo, url, fetchedAt, items, samples, links });
    const folder = resolve(context.cwd, options.out);
    try {
      removeOldViews(folder);
    } catch (error) {
      throw new CockpitFailure([`${COMMAND}: cannot clear ${options.out}: ${String(error)}`]);
    }
    for (const [name = "", text = ""] of [["queue.html", queue], ...views]) {
      const shown = `${options.out}/${name}`;
      writePageFile(COMMAND, join(folder, name), shown, text);
      context.log(`page: ${shown}`);
    }
    if (state.fetchHeads !== null) {
      context.log(`to compare every head with its evidence: ${state.fetchHeads}`);
    }
  });
}
