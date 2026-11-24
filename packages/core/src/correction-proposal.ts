import { z } from "zod";
import {
  CLASS_MESSAGE,
  CLASS_PATTERN,
  MIN_OCCURRENCES,
  distinctOccurrences,
  isReservedClass,
} from "./correction.ts";
import type { Correction, Occurrence } from "./correction.ts";

/**
 * Where proposal files live by convention, one per class: `.trellis/proposals/<class>.json`. The
 * folder is outside the agent paths of `.trellis/policy.json`, so the owner's merge of the PR
 * that adds a proposal is the acceptance of the class and its check (PRD J3 step 5).
 */
export const PROPOSALS_DIR = ".trellis/proposals";

/**
 * Where the check of a class sits, highest first. No `doc`: a proposal needs a check that fails at
 * a past commit, and prose cannot fail.
 */
export const PROPOSAL_LEVELS = ["architecture", "type", "lint", "ci", "test"] as const;

const SHA_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const NON_BLANK = "must be a non-blank string";
const PULL_NUMBER = "must be a positive whole number: the pull request's number";

const nonBlank = z.string({ error: NON_BLANK }).refine((value) => value.trim() !== "", NON_BLANK);

/**
 * A shell command stored as text: it is never run while validating (`propose` runs no check yet),
 * so all it must be is one non-blank line without a NUL character.
 */
const commandText = nonBlank
  .refine((value) => !/[\r\n]/.test(value), "must be one line (no line break)")
  .refine((value) => !value.includes("\0"), "must not contain a NUL character");

/** A list that names no entry twice; the issue sits at the repeated index. */
function uniqueList(item: z.ZodType<string>, what: string) {
  return z.array(item).superRefine((values, ctx) => {
    values.forEach((value, index) => {
      if (values.indexOf(value) !== index) {
        ctx.addIssue({ code: "custom", path: [index], message: `repeats ${what} ${value}` });
      }
    });
  });
}

const proposalSchema = z.strictObject({
  schema: z.literal(1, { error: "must be 1" }),
  class: z
    .string({ error: CLASS_MESSAGE })
    .regex(CLASS_PATTERN, CLASS_MESSAGE)
    .refine(
      (value) => !isReservedClass(value),
      "is a queue state (unclassified, dismissed), not the class of a mistake",
    ),
  level: z.enum(PROPOSAL_LEVELS, {
    error: `must be one of ${PROPOSAL_LEVELS.join(", ")} (no doc: prose cannot fail at a commit)`,
  }),
  sources: uniqueList(nonBlank, "the source").min(1, "must name at least one queue entry source"),
  failsAt: z.strictObject({
    commit: z
      .string({ error: "must be a full commit SHA" })
      .regex(SHA_PATTERN, "must be a full commit SHA: 40 or 64 lowercase hex digits"),
    source: nonBlank,
    pullRequest: z
      .strictObject({
        number: z
          .number({ error: PULL_NUMBER })
          .int(PULL_NUMBER)
          .positive(PULL_NUMBER)
          .max(Number.MAX_SAFE_INTEGER, PULL_NUMBER),
        bundle: nonBlank,
      })
      .optional(),
  }),
  check: z.strictObject({
    command: commandText,
    files: uniqueList(nonBlank, "the path"),
    setup: commandText.nullable(),
  }),
  rule: nonBlank,
});

/** A class proposal, `.trellis/proposals/<class>.json`, schema 1. */
export type CorrectionProposal = z.infer<typeof proposalSchema>;

/**
 * `failsAt.pullRequest`: the cited commit is one of pull request `number`, whose objects come
 * from the git bundle at the repo-relative path `bundle`, not an ancestor of `HEAD`.
 */
export type ProposalPullRequest = NonNullable<CorrectionProposal["failsAt"]["pullRequest"]>;

/** One schema problem: `key` is the dotted key path (`check.files.0`), `(root)` for the file. */
export interface ProposalIssue {
  readonly key: string;
  readonly message: string;
}

/** A proposal that breaks the schema; `issues` holds at most one problem per key path. */
export class CorrectionProposalError extends Error {
  readonly issues: readonly ProposalIssue[];

  constructor(issues: readonly ProposalIssue[]) {
    super(issues.map(({ key, message }) => `${key}: ${message}`).join("\n"));
    this.name = "CorrectionProposalError";
    this.issues = issues;
  }
}

/**
 * Validates a parsed proposal file: schema 1, no unknown key at any level. Throws a
 * `CorrectionProposalError` naming each invalid key path.
 */
export function parseCorrectionProposal(input: unknown): CorrectionProposal {
  const result = proposalSchema.safeParse(input);
  if (result.success) return result.data;
  const seen = new Set<string>();
  const issues: ProposalIssue[] = [];
  for (const issue of result.error.issues) {
    const key = issue.path.length === 0 ? "(root)" : issue.path.map(String).join(".");
    if (seen.has(key)) continue;
    seen.add(key);
    issues.push({ key, message: issue.message });
  }
  throw new CorrectionProposalError(issues);
}

/** What the queue says about a proposal: its occurrences and every problem, in file order. */
export interface ProposalQueueVerdict {
  /** Distinct occurrences of the cited sources that are queued with the proposal's class. */
  readonly occurrences: readonly Occurrence[];
  readonly problems: readonly string[];
}

/** `<n> occurrence(s) (<labels>)`. */
export function occurrencesText(occurrences: readonly Occurrence[]): string {
  const n = occurrences.length;
  const labels = occurrences.map(({ label }) => label).join(", ");
  return `${String(n)} occurrence${n === 1 ? "" : "s"}${n === 0 ? "" : ` (${labels})`}`;
}

/** The problem with `sources[index]`, or null when it is queued with the proposal's class. */
function sourceProblem(
  proposal: CorrectionProposal,
  entries: readonly Correction[],
  source: string,
  index: number,
): string | null {
  const queued = entries.filter((entry) => entry.source === source);
  if (queued.some((entry) => entry.class === proposal.class)) return null;
  if (queued.length === 0)
    return `sources.${String(index)}: ${source} is the source of no queue entry`;
  const classes = [...new Set(queued.map((entry) => entry.class))].join(", ");
  return `sources.${String(index)}: ${source} is queued as ${classes}, not ${proposal.class}`;
}

/** One problem per entry of the class whose `rule` is neither null nor the proposal's. */
function ruleProblems(proposal: CorrectionProposal, entries: readonly Correction[]): string[] {
  return entries
    .filter((entry) => entry.class === proposal.class)
    .filter((entry) => entry.rule !== null && entry.rule !== proposal.rule)
    .map(
      (entry) =>
        `class: ${proposal.class} is enforced already: the entry from ${entry.source} has rule ${JSON.stringify(entry.rule)}, not null or the proposal's ${JSON.stringify(proposal.rule)}`,
    );
}

/**
 * Checks a parsed proposal against the queue `entries`, without git or files: every source is
 * the `source` of an entry of the proposal's class; no entry of the class has a `rule` other
 * than null or the proposal's; the cited sources make at least `MIN_OCCURRENCES` distinct
 * occurrences (`distinctOccurrences`, the count `report` uses); `failsAt.source` is one of them.
 */
export function proposalQueueVerdict(
  proposal: CorrectionProposal,
  entries: readonly Correction[],
): ProposalQueueVerdict {
  const problems: string[] = [];
  const counted: string[] = [];
  proposal.sources.forEach((source, index) => {
    const problem = sourceProblem(proposal, entries, source, index);
    if (problem === null) counted.push(source);
    else problems.push(problem);
  });
  problems.push(...ruleProblems(proposal, entries));
  const occurrences = distinctOccurrences(counted);
  if (occurrences.length < MIN_OCCURRENCES) {
    problems.push(
      `sources: ${occurrencesText(occurrences)} of ${proposal.class} in the queue; a proposal needs at least ${String(MIN_OCCURRENCES)} distinct occurrences (sources of one issue, pull request, review record or commit count once)`,
    );
  }
  if (!proposal.sources.includes(proposal.failsAt.source)) {
    problems.push(`failsAt.source: ${proposal.failsAt.source} is not one of sources`);
  }
  return { occurrences, problems };
}

/** A commit of `HEAD`'s first-parent history, newest first: its SHA and its subject line. */
export interface HistorySubject {
  readonly sha: string;
  readonly subject: string;
}

/**
 * The newest commit of `history` that merged pull request `number`: its subject ends with
 * ` (#<number>)`, as GitHub's squash merge writes it. Null when there is none.
 */
export function squashMergeOf(number: number, history: readonly HistorySubject[]): string | null {
  const suffix = ` (#${String(number)})`;
  return history.find(({ subject }) => subject.trimEnd().endsWith(suffix))?.sha ?? null;
}

const REVIEW_RECORD_FINDING =
  /(?:^[0-9A-Fa-f]{40}(?:[0-9A-Fa-f]{24})?:|\/blob\/[0-9A-Fa-f]{40}(?:[0-9A-Fa-f]{24})?\/)\.trellis\/evidence\/(\d+)\/review\.json#finding-\d+$/;

/**
 * The ticket whose review record a source names (`<blob URL>/.trellis/evidence/<N>/review.json#finding-<i>`
 * or `<sha>:.trellis/evidence/<N>/review.json#finding-<i>`, as `collect` writes them), or null.
 */
export function reviewRecordTicket(source: string): number | null {
  const ticket = REVIEW_RECORD_FINDING.exec(source)?.[1];
  return ticket === undefined ? null : Number(ticket);
}

/**
 * Why the squash merge `merge` of pull request `number`, with the full commit message `message`,
 * does not tie it to `failsAt.source`, or null: a source that is a review record finding of ticket
 * `<N>` needs the line `Closes #<N>` in the message (as `ticket.mjs ship` writes the PR body);
 * any other source needs nothing.
 */
export function squashCloseProblem(
  pullRequest: { readonly number: number; readonly merge: string; readonly message: string },
  source: string,
): string | null {
  const ticket = reviewRecordTicket(source);
  if (ticket === null) return null;
  const closes = `Closes #${String(ticket)}`;
  if (pullRequest.message.split("\n").some((line) => line.trim() === closes)) return null;
  return `failsAt.pullRequest.number: ${pullRequest.merge}, the squash merge of #${String(pullRequest.number)}, does not close #${String(ticket)}, the ticket of failsAt.source (no line "${closes}")`;
}
