import { z } from "zod";
import type { HeadJudgement } from "./cockpit-head.ts";
import { shownText } from "./cockpit-html.ts";
import { cappedLine } from "./cockpit-snapshot.ts";
import { EVIDENCE_REVIEW_MARKER, GithubResponseError } from "./github-snapshot-api.ts";
import { commitSha, issueLines } from "./github-snapshot.ts";

// A judgement on the evidence as a GitHub review (K-3), pure: the text of the review, and what the
// server reads of GitHub's answers around it. docs/architecture/cockpit.md, "An approval is a
// person's act".

export const REVIEW_DECISIONS = ["approve", "request-changes"] as const;
export type ReviewDecision = (typeof REVIEW_DECISIONS)[number];

/** GitHub's name of each decision in `POST …/pulls/{n}/reviews`. */
export const REVIEW_EVENTS: Readonly<Record<ReviewDecision, string>> = {
  approve: "APPROVE",
  "request-changes": "REQUEST_CHANGES",
};

/** Criteria a review lists; GitHub refuses a body above 65536 characters. */
const CRITERIA_MAX = 100;

/**
 * `text`, which a pull request wrote, as one line of code: no mention, link, reference or comment
 * comes of it in a review that stands under the reviewer's name.
 */
function quoted(text: string): string {
  const line = cappedLine(shownText(text));
  const runs = [...line.matchAll(/`+/g)].map(([run]) => run.length);
  const fence = "`".repeat(Math.max(0, ...runs) + 1);
  return fence.length === 1 ? `\`${line}\`` : `${fence} ${line} ${fence}`;
}

export interface EvidenceReviewInput {
  readonly decision: ReviewDecision;
  readonly headSha: string;
  readonly head: Pick<HeadJudgement, "criteria">;
  readonly digest: string;
  /** What has to change, in the reviewer's words; empty for an approval. */
  readonly note: string;
}

/**
 * The body of the review: the marker as its first line, by which the trust quota knows it, then
 * what was judged.
 */
export function evidenceReviewBody(input: EvidenceReviewInput): string {
  const { decision, headSha, head, digest, note } = input;
  const verdict = decision === "approve" ? "Approved" : "Changes requested";
  const listed = head.criteria.slice(0, CRITERIA_MAX);
  const left = head.criteria.length - listed.length;
  return [
    EVIDENCE_REVIEW_MARKER,
    `${verdict} on the evidence at ${headSha}, without a review of the diff.`,
    ...(note === "" ? [] : ["", note]),
    "",
    "Criteria that were shown, each with a proof that passed on this head:",
    "",
    ...listed.map(({ id, text }) => `- ${id}: ${quoted(text)}`),
    ...(left === 0 ? [] : [`- and ${String(left)} more`]),
    "",
    `The judgement rests on the evidence record with the sha256 ${digest}.`,
    "",
  ].join("\n");
}

/**
 * Whether `token` is one of an App by its prefix: `ghs_` of an installation, a workflow's
 * `GITHUB_TOKEN` among them, `ghu_` of an App that acts for a person.
 */
export const isAppToken = (token: string): boolean => /^gh[su]_/.test(token);

function parsed<T>(schema: z.ZodType<T>, json: unknown): T {
  const result = schema.safeParse(json);
  if (result.success) return result.data;
  throw new GithubResponseError(issueLines(result.error.issues));
}

const accountId = z.number().int().positive();
const viewerSchema = z.object({ id: accountId, type: z.string() });

/** Whose token it is, from `GET /user`: the account's id, and whether it is a person's. */
export function parseViewer(json: unknown): { readonly id: number; readonly person: boolean } {
  const { id, type } = parsed(viewerSchema, json);
  return { id, person: type === "User" };
}

const reviewedPullSchema = z.object({
  state: z.string(),
  draft: z.boolean().optional(),
  head: z.object({ sha: commitSha }),
  base: z.object({ ref: z.string().min(1) }),
  user: z.object({ id: accountId }).nullable(),
});

/** A pull request right before its review is sent. */
export interface ReviewedPull {
  /** Open and no draft. */
  readonly ready: boolean;
  readonly headSha: string;
  readonly base: string;
  /** The author's account id; null for a deleted account. */
  readonly author: number | null;
}

/** Maps `GET /repos/{o}/{r}/pulls/{n}`. */
export function parseReviewedPull(json: unknown): ReviewedPull {
  const { state, draft = false, head, base, user } = parsed(reviewedPullSchema, json);
  const author = user?.id ?? null;
  return { ready: state === "open" && !draft, headSha: head.sha, base: base.ref, author };
}

const branchTipSchema = z.object({ object: z.object({ sha: z.string().regex(/^[0-9a-f]{40}$/) }) });

/** The commit a branch is at: maps `GET /repos/{o}/{r}/git/ref/heads/{branch}`. */
export const parseBranchTip = (json: unknown): string => parsed(branchTipSchema, json).object.sha;

const sentSchema = z.object({ html_url: z.url({ protocol: /^https$/ }) });

/** The page of the review GitHub created. */
export const parseSentReview = (json: unknown): string => parsed(sentSchema, json).html_url;
