import {
  DEFAULT_BASE,
  GATE_CONFIG_PATH,
  NOTE_MAX,
  OPEN_SNAPSHOT_PATH,
  REVIEW_EVENTS,
  evidenceReviewBody,
  graphqlUrl,
  isAppToken,
  parseBranchTip,
  parseReviewedPull,
  parseSentReview,
  parseViewer,
} from "@aletha/core";
import type {
  HeadJudgement,
  OpenPull,
  Policy,
  QueueItem,
  ReviewDecision,
  ReviewedPull,
} from "@aletha/core";
import { EvidenceFailure } from "../evidence/index.ts";
import { GithubApi, GithubFailure, RateLimited, planSnapshotFetch } from "../github/index.ts";
import type { GithubCaller } from "../github/index.ts";
import { MetricsFailure } from "../metrics/index.ts";
import { DEFAULT_POLICY_PATH } from "../policy/index.ts";
import type { OpenFetchContext } from "./fetch.ts";
import { freshPull } from "./fetch-pull.ts";
import type { PullSession } from "./fetch-pull.ts";
import {
  CockpitFailure,
  bundleDigest,
  commitAt,
  openState,
  policyOf,
  queueOf,
} from "./repository.ts";
import { viewedPull } from "./review.ts";

// A judgement given on the evidence view, sent to GitHub as one review (K-3). Everything the
// judgement rests on is read again from GitHub first, never taken from the page or its snapshot,
// and one doubt sends nothing. docs/architecture/cockpit.md, "An approval is a person's act".

const CALLER: GithubCaller = {
  command: "cockpit serve",
  userAgent: "aletha-cockpit-serve",
  access:
    "the token needs read and write access to Pull requests, and read access to Issues, Checks, Commit statuses and Contents",
};

/** What the reviewer sent, and the head and the base branch the page showed. */
export interface ReviewAsk {
  readonly number: number;
  readonly decision: ReviewDecision;
  readonly head: string;
  readonly base: string;
  /** What has to change; empty for an approval. */
  readonly note: string;
}

/** Where the clone is and which repository of which API it is about. */
export interface ReviewPlace {
  readonly root: string;
  readonly repo: string;
  readonly apiUrl: string;
  /** Aborted when the cockpit ends: a review that was not sent by then is not sent at all. */
  readonly stop?: AbortSignal;
  /** Runs right before the review is sent. */
  readonly onSend?: () => void;
}

/** The page of the review, why none was created, why nobody can say, or that there is one already. */
export type ReviewResult =
  | { readonly sent: string }
  | { readonly refused: readonly string[] }
  | { readonly unknown: readonly string[] }
  | { readonly standing: readonly string[] };

/** Why nothing is sent. */
class Refusal extends Error {
  readonly lines: readonly string[];

  constructor(lines: readonly string[]) {
    super(lines.join("\n"));
    this.name = "Refusal";
    this.lines = lines;
  }
}

/** The review was sent, and no answer says what became of it. */
class Unanswered extends Refusal {}

/** GitHub holds such a judgement of this head already, perhaps this reviewer's own. */
class Standing extends Refusal {}

const refuse = (...lines: string[]): never => {
  throw new Refusal(lines);
};

/** The sentence of a request for changes; an approval has none. */
function noteOf({ decision, note }: ReviewAsk): string {
  const sentence = note.trim();
  if (decision === "approve") return "";
  if (sentence === "" || /[\r\n]/.test(sentence) || sentence.length > NOTE_MAX) {
    return refuse(
      `A request for changes needs one sentence of at most ${String(NOTE_MAX)} characters that says what has to change.`,
    );
  }
  return sentence;
}

function sessionOf({ repo, apiUrl }: ReviewPlace, context: OpenFetchContext): PullSession {
  const since = context.now().toISOString().slice(0, 10);
  const plan = planSnapshotFetch(CALLER, OPEN_SNAPSHOT_PATH, { repo, apiUrl, since }, context);
  if (isAppToken(plan.token)) {
    refuse(
      "This is an App's or a workflow's token. An approval is a person's act: start the cockpit with a token of your own.",
    );
  }
  const api = new GithubApi({
    ...CALLER,
    base: plan.base,
    token: plan.token,
    fetch: context.fetch,
    now: () => context.now().getTime(),
    wait: context.wait,
  });
  return { command: CALLER.command, api, plan, graphql: new URL(graphqlUrl(plan.base)) };
}

/** The account id of the person whose token it is; refuses an App's token, which has none. */
async function reviewer({ api }: PullSession): Promise<number> {
  const { id, person } = (await api.get(api.url("/user"), parseViewer)).value;
  if (!person) refuse("The token does not belong to a person, and an approval is a person's act.");
  return id;
}

const MOVED = "Look at the new state before you judge it.";

/** Refuses when `now` is not what `ask` was given for. */
function sameState(ask: ReviewAsk, now: Pick<ReviewedPull, "headSha" | "base">): void {
  if (now.headSha !== ask.head) {
    const [shown, there] = [ask.head, now.headSha].map((sha) => sha.slice(0, 10));
    refuse(`The head moved from ${shown ?? ""} to ${there ?? ""}. ${MOVED}`);
  }
  if (now.base !== ask.base) {
    refuse(`The base branch is ${now.base} now, not ${ask.base}. ${MOVED}`);
  }
}

/**
 * Refuses unless the clone has the branch the evidence is compared with where GitHub has it now:
 * against an older one, evidence can look current that is not.
 */
async function sameBase({ api }: PullSession, { root, repo }: ReviewPlace, policy: Policy) {
  const ref = policy.base ?? DEFAULT_BASE;
  const branch = /^refs\/(?:remotes\/origin|heads)\/(.+)$/.exec(ref)?.[1];
  if (branch === undefined) return refuse(`The policy's base ${ref} is no branch of GitHub.`);
  const path = branch.split("/").map(encodeURIComponent).join("/");
  const tip = await api.get(api.url(`/repos/${repo}/git/ref/heads/${path}`), parseBranchTip);
  if (commitAt(root, ref) === tip.value) return;
  refuse(
    `This clone has another ${branch} than GitHub, so the evidence was not compared with the one it is merged into: git fetch origin ${branch}`,
  );
}

/** Refuses when the judgement `ask` gives is there already, as after an answer that got lost. */
function notStanding(ask: ReviewAsk, reviews: OpenPull["reviews"]): void {
  const [state, name] =
    ask.decision === "approve"
      ? ["APPROVED", "an approval"]
      : ["CHANGES_REQUESTED", "a request for changes"];
  if (!reviews.some((review) => review.state === state && review.commit === ask.head)) return;
  throw new Standing([
    `GitHub has ${name} of the head ${ask.head.slice(0, 10)} already; it may be yours. Nothing more was sent.`,
  ]);
}

interface Judged {
  readonly item: QueueItem;
  readonly head: HeadJudgement;
  readonly digest: string;
}

/** The judgement of the queue's own rule over what GitHub says now; refuses when it does not hold. */
async function judgedNow(
  session: PullSession,
  ask: ReviewAsk,
  place: ReviewPlace,
  on: string,
): Promise<Judged> {
  const policyIn = (branch: string, texts: Readonly<Record<string, string | undefined>>) =>
    policyOf(CALLER.command, branch, texts[DEFAULT_POLICY_PATH]);
  const paths = [DEFAULT_POLICY_PATH, GATE_CONFIG_PATH];
  const { open, texts } = await freshPull(
    session,
    ask.number,
    paths,
    (branch, read) => policyIn(branch, read).branchPrefix,
  );
  const [pull] = open.pulls;
  if (pull !== undefined) {
    sameState(ask, pull);
    notStanding(ask, pull.reviews);
  }
  const policy = policyIn(open.defaultBranch, texts);
  await sameBase(session, place, policy);
  const { root } = place;
  const state = openState({ root, open, policy, gate: texts[GATE_CONFIG_PATH] });
  const [item] = queueOf(state, on);
  if (item === undefined) {
    return refuse(
      "It does not wait for a person any more: it is a draft, has an approval of this head, or merges by itself.",
    );
  }
  if (item.missing.length > 0) return refuse(...item.missing);
  const { head } = viewedPull(state, item);
  const issue = pull?.ticket?.number;
  const digest = issue === undefined ? null : bundleDigest(root, ask.head, issue);
  if (head === null || digest === null) return refuse("This clone holds no evidence at this head.");
  return { item, head, digest };
}

/** Refuses when the pull request is not to be judged by `viewer` any more, right before sending. */
function stillOpenTo(viewer: number, ask: ReviewAsk, now: ReviewedPull): void {
  sameState(ask, now);
  if (!now.ready) refuse("It is closed, merged or a draft by now.");
  if (now.author === viewer) {
    refuse("This is your own pull request: somebody else has to judge it.");
  }
}

async function sendReview(ask: ReviewAsk, place: ReviewPlace, context: OpenFetchContext) {
  const note = noteOf(ask);
  const session = sessionOf(place, context);
  const { api } = session;
  const viewer = await reviewer(session);
  const on = context.now().toISOString().slice(0, 10);
  const { head, digest } = await judgedNow(session, ask, place, on);
  const url = api.url(`/repos/${place.repo}/pulls/${String(ask.number)}`);
  stillOpenTo(viewer, ask, (await api.get(url, parseReviewedPull)).value);
  const { decision, head: headSha } = ask;
  const review = {
    commit_id: headSha,
    event: REVIEW_EVENTS[decision],
    body: evidenceReviewBody({ decision, headSha, head, digest, note }),
  };
  const target = api.url(`/repos/${place.repo}/pulls/${String(ask.number)}/reviews`);
  if (place.stop?.aborted === true) refuse("The cockpit was ended before the review was sent.");
  place.onSend?.();
  try {
    return await api.post(target, review, parseSentReview);
  } catch (error) {
    if (isRefused(error)) throw error;
    throw new Unanswered([
      "GitHub did not say what became of the review, so it may be there or not: look at the pull request before you send it again.",
      ...(error instanceof GithubFailure ? error.lines : [String(error)]),
    ]);
  }
}

/** Whether GitHub answered that it did not create the review; anything else leaves that open. */
function isRefused(error: unknown): boolean {
  if (error instanceof RateLimited) return true;
  const status = error instanceof GithubFailure ? error.status : null;
  return status !== null && status >= 400 && status < 500;
}

/** The lines of a refusal; anything that is none is thrown on. */
function linesOf(error: unknown): readonly string[] {
  if (error instanceof RateLimited) {
    const reset = error.resetAt ?? "a time GitHub did not name";
    return [`GitHub's rate limit is reached; it resets at ${reset}.`];
  }
  if (error instanceof EvidenceFailure) return [error.message];
  const known =
    error instanceof Refusal ||
    error instanceof GithubFailure ||
    error instanceof CockpitFailure ||
    error instanceof MetricsFailure;
  if (!known) throw error;
  return error.lines;
}

/**
 * Sends the judgement `ask` as one review of exactly the head that was shown, with the reviewer's
 * own token. Before that it reads whose token it is, the pull request, its checks, reviews, paths
 * and evidence, and the default branch's policy and gate config from GitHub, asks the queue's rule
 * over them, and last looks at the head, the base, the author and the state once more. It never
 * merges.
 */
export async function submitReview(
  ask: ReviewAsk,
  place: ReviewPlace,
  context: OpenFetchContext,
): Promise<ReviewResult> {
  try {
    return { sent: await sendReview(ask, place, context) };
  } catch (error) {
    if (error instanceof Unanswered) return { unknown: error.lines };
    if (error instanceof Standing) return { standing: error.lines };
    return { refused: [...linesOf(error), "No review was created."] };
  }
}
