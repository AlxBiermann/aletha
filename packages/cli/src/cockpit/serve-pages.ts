import { existsSync } from "node:fs";
import { join, relative } from "node:path";
import {
  GITHUB_SNAPSHOT_PATH,
  addDays,
  decisionForms,
  levelTable,
  onEvidenceAlone,
  refreshForm,
  renderEvidenceView,
  renderOutcome,
  renderReviewQueue,
  sampleForm,
  unsignedDecision,
} from "@aletha/core";
import type {
  CockpitLinks,
  Decision,
  FormTarget,
  Html,
  MediaView,
  OpenPull,
  Outcome,
  QueueItem,
  ShownMedia,
} from "@aletha/core";
import type { HeadMedia } from "./review.ts";
import type { OpenFetchContext } from "./fetch.ts";
import { TREND_DAYS, overviewPage } from "./page.ts";
import {
  bundleDigest,
  dayOf,
  defaultBranch,
  guarded,
  queueOf,
  readOpenState,
} from "./repository.ts";
import type { HeadMemo, OpenState } from "./repository.ts";
import { mediaOf, mediaRoots, viewedPull } from "./review.ts";
import { sampleView } from "./sample.ts";
import type { CockpitSession } from "./session.ts";

// The pages of the running cockpit: those of `cockpit page` and `cockpit review`, read anew from
// the snapshots and the clone for every request, with routes for links and forms for commands.

const COMMAND = "cockpit serve";

/** One file of a head's evidence, as the page that shows it read and checked it. */
export interface ShelvedMedia {
  readonly type: string;
  readonly bytes: Uint8Array;
}

/** A review this session sent, which a snapshot from before it does not know. */
export interface OwnReview {
  readonly number: number;
  readonly headSha: string;
  readonly state: "APPROVED" | "CHANGES_REQUESTED";
  readonly sentAt: string;
}

/** What the running cockpit knows. */
export interface Served {
  readonly session: CockpitSession;
  readonly context: OpenFetchContext;
  readonly root: string;
  readonly apiUrl: string;
  /** Checkouts that may show a head's media, as named with `--media`. */
  readonly mediaFolders: readonly string[];
  /** Whether there is a token: without one no form that talks to GitHub is offered. */
  readonly signed: boolean;
  /** By pull request and head, the media of the views shown last. */
  readonly shelf: Map<string, readonly ShelvedMedia[]>;
  readonly own: OwnReview[];
  readonly memo: HeadMemo;
}

/** Heads whose media stay in memory: those of one view may hold 50 MiB. */
const SHELF_MAX = 4;

const TYPES = { screenshot: "image/png", video: "video/webm", trace: "application/zip" } as const;

export const routesOf = ({ session: { path } }: Pick<Served, "session">) => ({
  overview: `${path}/overview`,
  queue: `${path}/queue`,
  fetch: `${path}/fetch`,
  sample: `${path}/sample`,
  pull: (number: number) => `${path}/pull/${String(number)}`,
  review: (number: number) => `${path}/review/${String(number)}`,
  outcome: (index: number) => `${path}/outcome/${String(index)}`,
  media: (head: string, index: number) => `${path}/media/${head}/${String(index)}`,
});

const linksOf = (served: Served): CockpitLinks => {
  const { overview, queue, pull } = routesOf(served);
  return { overview, queue, pull };
};

const target = ({ session }: Served, action: string): FormTarget => ({
  action,
  token: session.formToken,
});

/** The snapshots a button fetches again, with its label. */
const REFRESH = {
  open: "Fetch the open pull requests again",
  merged: "Fetch the merged pull requests again",
} as const;
export type RefreshKind = keyof typeof REFRESH;

export const isRefreshKind = (what: string): what is RefreshKind => Object.hasOwn(REFRESH, what);

const refreshOf = (served: Served, kind: RefreshKind): Html | null =>
  served.signed ? refreshForm(target(served, routesOf(served).fetch), kind, REFRESH[kind]) : null;

/** The first day `cockpit page` needs of the merged pull requests on the day `on`. */
export const mergedSince = (on: string): string =>
  addDays(on, -(TREND_DAYS + levelTable().windowDays));

export const dayNow = ({ context }: Served): string => dayOf(COMMAND, undefined, context);

/** The state of the snapshot, with the reviews this session sent after it was taken. */
function stateNow({ context, own, memo }: Served): OpenState {
  const state = readOpenState(COMMAND, undefined, context, memo);
  const later = own.filter(({ sentAt }) => Date.parse(sentAt) >= Date.parse(state.open.fetchedAt));
  const reviewed = (pull: OpenPull): OpenPull => {
    const given = later
      .filter(({ number, headSha }) => number === pull.number && headSha === pull.headSha)
      .map((review) => ({ state: review.state, commit: review.headSha }));
    return given.length === 0 ? pull : { ...pull, reviews: [...pull.reviews, ...given] };
  };
  return { ...state, open: { ...state.open, pulls: state.open.pulls.map(reviewed) } };
}

const shelfKey = ({ number, headSha }: OpenPull) => `${String(number)}-${headSha}`;

/** Puts `media` on the shelf and says where the page finds each file: by its index, never by a path. */
function shelved(served: Served, pull: OpenPull, media: HeadMedia): MediaView {
  if ("why" in media) return media;
  const key = shelfKey(pull);
  const files: ShelvedMedia[] = [];
  const runs = new Map<string, ShownMedia[]>();
  for (const [id, items] of media.runs) {
    const shown = items.map((item) => {
      files.push({ type: TYPES[item.kind], bytes: Buffer.from(item.base64, "base64") });
      return { ...item, src: routesOf(served).media(key, files.length - 1) };
    });
    runs.set(id, shown);
  }
  const { shelf } = served;
  shelf.delete(key);
  shelf.set(key, files);
  for (const old of [...shelf.keys()].slice(0, -SHELF_MAX)) shelf.delete(old);
  return { needs: "served", runs };
}

/** The forms for `item`, or how to get them; shown only where the evidence is enough. */
function decisionOf(served: Served, state: OpenState, item: QueueItem): Decision | null {
  const { pull, head } = viewedPull(state, item);
  if (!onEvidenceAlone(item) || head === null || pull.ticket === null) return null;
  if (!served.signed) return unsignedDecision(item);
  const digest = bundleDigest(served.root, pull.headSha, pull.ticket.number);
  if (digest === null) return null;
  const review = target(served, routesOf(served).review(item.number));
  return decisionForms({ review, item, base: pull.base, head, digest });
}

export function queuePage(served: Served): string {
  const { context } = served;
  const state = stateNow(served);
  const on = dayNow(served);
  const { repo, url, fetchedAt } = state.open;
  const refresh = refreshOf(served, "open");
  const sample = target(served, routesOf(served).sample);
  return renderReviewQueue({
    repo,
    url,
    fetchedAt,
    items: queueOf(state, on),
    samples: sampleView(on, undefined, context.cwd, state.open.defaultBranch),
    links: linksOf(served),
    actions: { refresh, sample: (drawn, day) => sampleForm(sample, drawn, day) },
  });
}

/** The evidence view of pull request `number`; null when it does not wait for a person. */
export function pullPage(served: Served, number: number): string | null {
  const { context, root, mediaFolders } = served;
  const state = stateNow(served);
  const item = queueOf(state, dayNow(served)).find((candidate) => candidate.number === number);
  if (item === undefined) return null;
  const { pull, head } = viewedPull(state, item);
  const roots = mediaRoots(mediaFolders, root, context.cwd);
  const media = shelved(served, pull, mediaOf(pull, state, roots));
  const decision = decisionOf(served, state, item);
  const refresh = refreshOf(served, "open");
  return renderEvidenceView({
    open: state.open,
    pull,
    item,
    head,
    policy: state.policy,
    media,
    links: linksOf(served),
    ...(decision === null ? {} : { decision }),
    ...(refresh === null ? {} : { refresh }),
  });
}

export function levelsPage(served: Served): string {
  const { context, root } = served;
  const file = join(root, GITHUB_SNAPSHOT_PATH);
  const github = existsSync(file) ? relative(context.cwd, file) : undefined;
  const refresh = refreshOf(served, "merged");
  const options = { on: dayNow(served), ref: defaultBranch(COMMAND, root), github };
  const button = refresh === null ? {} : { refresh };
  return overviewPage({ ...options, ...button }, linksOf(served), context.cwd);
}

/** The page of `outcome`; `again` adds the button that fetches the open pull requests. */
export function outcomePage(served: Served, outcome: Outcome, again: RefreshKind | null): string {
  return renderOutcome(outcome, linksOf(served), again === null ? null : refreshOf(served, again));
}

/** What `render` gives, or the lines of the refusal that kept it from being shown. */
export function shown<T>(
  served: Served,
  render: () => T,
): { readonly value: T } | readonly string[] {
  const lines: string[] = [];
  const values: T[] = [];
  guarded({ ...served.context, error: (line) => lines.push(line) }, () => {
    values.push(render());
  });
  const [value] = values;
  return value === undefined ? lines : { value };
}
