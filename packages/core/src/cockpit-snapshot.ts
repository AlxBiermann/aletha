import { z } from "zod";
import { AUTHOR_KINDS } from "./github-actor.ts";
import { REPO_NAME, commitSha, issueLines, timestamp } from "./github-snapshot.ts";

// The snapshot of `aletha cockpit fetch` (K-3): the open pull requests of one repository as the
// review queue reads them. Metadata only: no body, comment, diff, source or login. The title is
// the one text a pull request wrote that is kept, on one line and capped; it, the paths, the
// branch and the check names stay untrusted for every reader.
// docs/architecture/cockpit-pages.md, "Snapshot of the open pull requests".

/** Where `cockpit fetch` writes the snapshot by default, from the repository root; git-ignored. */
export const OPEN_SNAPSHOT_PATH = ".aletha/.cache/cockpit/open.json";

/** The longest title, check name and problem of a bundle that is kept, in UTF-16 units. */
export const OPEN_TEXT_MAX = 200;

/** Characters that end a line, move the cursor or reorder text: none is kept in a one-line text. */
const UNPRINTABLE = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]+/gu;

/**
 * `text` as one line that is safe to print: each run of control, format and separator characters
 * and lone surrogates becomes a space, and what is longer than `OPEN_TEXT_MAX` ends in `…`.
 */
export function cappedLine(text: string): string {
  const line = text.replace(UNPRINTABLE, " ").replace(/\s+/g, " ").trim();
  if (line.length <= OPEN_TEXT_MAX) return line;
  // The cut may leave half of a surrogate pair, which the pattern then takes away.
  return `${line
    .slice(0, OPEN_TEXT_MAX - 1)
    .replace(/[\uD800-\uDBFF]$/, "")
    .trimEnd()}…`;
}

const keptLine = z
  .string()
  .max(OPEN_TEXT_MAX)
  .refine((text) => cappedLine(text) === text, "must be one line without control characters");

/** What a check says once it finished: GitHub's conclusions in lower case. */
export const CHECK_CONCLUSIONS = [
  "success",
  "failure",
  "neutral",
  "skipped",
  "cancelled",
  "timed_out",
  "action_required",
  "stale",
  "startup_failure",
] as const;

const count = z.number().int().nonnegative();
const positive = z.number().int().positive();

const checkSchema = z.strictObject({
  name: keptLine,
  /** Null while the check waits or runs. */
  conclusion: z.enum(CHECK_CONCLUSIONS).nullable(),
  /** The summary counts of an `aletha/*` check run; null for every other check. */
  counts: z.strictObject({ passed: count, total: count }).nullable(),
});

/** The latest opinion of one person with write access who is not the author; never who. */
const reviewSchema = z.strictObject({
  state: z.enum(["APPROVED", "CHANGES_REQUESTED", "DISMISSED"]),
  /** The commit the review was given for; null when GitHub no longer names it. */
  commit: commitSha.nullable(),
});

const proofSchema = z.strictObject({
  id: z.string().regex(/^P\d+$/),
  exitCode: z.number().int(),
  expectExit: count,
  /** The change key the proof ran on; null in a record without one, which is stale. */
  changeHash: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable(),
  /** Screenshots and videos the proof registered. */
  media: count,
});

/** The evidence bundle at the head, read for its record and its listing only. */
const evidenceSchema = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("none") }),
  z.strictObject({ state: z.literal("invalid"), problem: keptLine.min(1) }),
  z.strictObject({ state: z.literal("valid"), proofs: z.array(proofSchema).min(1) }),
]);

/**
 * Who wrote the ticket: `member` has write access or belongs to the owner, `app` is a GitHub App,
 * `stranger` is anyone else, `unknown` when GitHub does not say.
 */
const TICKET_AUTHORS = ["member", "app", "stranger", "unknown"] as const;

const openPullSchema = z.strictObject({
  number: positive,
  title: keptLine,
  headSha: commitSha,
  headBranch: z.string().min(1),
  base: z.string().min(1),
  draft: z.boolean(),
  createdAt: timestamp,
  /** `human` for a person, `bot` for an app, `unknown` for a deleted account. */
  author: z.enum(AUTHOR_KINDS).exclude(["pr-author"]),
  files: z.array(z.string().min(1)),
  /** Those of `files` that were renamed: GitHub does not say from where. */
  renamed: z.array(z.string().min(1)),
  checks: z.array(checkSchema),
  reviews: z.array(reviewSchema),
  unresolvedThreads: count,
  autoMerge: z.boolean(),
  /** The page of this head's media, from the comment of `github-actions[bot]` only. */
  evidencePage: z.url({ protocol: /^https$/ }).nullable(),
  /** The ticket the head branch names; null on any other branch. */
  ticket: z.strictObject({ number: positive, author: z.enum(TICKET_AUTHORS) }).nullable(),
  evidence: evidenceSchema,
});

/**
 * The names of the checks GitHub requires on a base branch, by its rulesets and its protection.
 * `known` is false when GitHub did not let the token read one of the two: then more may be required.
 */
const requiredSchema = z.strictObject({
  base: z.string().min(1),
  known: z.boolean(),
  checks: z.array(z.string().min(1)),
});

const openSnapshotSchema = z
  .strictObject({
    schema: z.literal(1),
    repo: z.string().regex(REPO_NAME, "must be <owner>/<name>"),
    /** The repository's page: every link of the cockpit starts with it. */
    url: z.url({ protocol: /^https$/ }),
    defaultBranch: z.string().min(1),
    fetchedAt: timestamp,
    /** One entry per base branch of `pulls`. */
    required: z.array(requiredSchema),
    pulls: z
      .array(openPullSchema)
      .refine(
        (pulls) => pulls.every(({ number }, i) => i === 0 || (pulls[i - 1]?.number ?? 0) < number),
        "must be sorted by number, each once",
      ),
  })
  .refine(({ url, repo }) => new URL(url).pathname.toLowerCase() === `/${repo.toLowerCase()}`, {
    path: ["url"],
    message: "must be the page of `repo`",
  });

export type OpenSnapshot = z.infer<typeof openSnapshotSchema>;
export type OpenPull = z.infer<typeof openPullSchema>;
export type OpenCheck = z.infer<typeof checkSchema>;
export type OpenReview = z.infer<typeof reviewSchema>;
export type OpenRequired = z.infer<typeof requiredSchema>;
export type OpenEvidence = z.infer<typeof evidenceSchema>;
export type TicketAuthor = (typeof TICKET_AUTHORS)[number];

/** Invalid snapshot; `issues` holds one `<dotted.key.path>: <message>` line per problem. */
export class OpenSnapshotError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(issues.join("\n"));
    this.name = "OpenSnapshotError";
    this.issues = issues;
  }
}

/** Validates parsed JSON as the snapshot; throws an `OpenSnapshotError` naming each key path. */
export function parseOpenSnapshot(input: unknown): OpenSnapshot {
  const result = openSnapshotSchema.safeParse(input);
  if (result.success) return result.data;
  throw new OpenSnapshotError(issueLines(result.error.issues));
}

/**
 * The snapshot's text: pulls by number, two-space indent, a final newline. What breaks the schema
 * is refused here (`OpenSnapshotError`), so no such file is ever written. The keys of `snapshot`
 * come out in schema order: the parser builds the object anew.
 */
export function serializeOpenSnapshot(snapshot: OpenSnapshot): string {
  const pulls = [...snapshot.pulls].sort((a, b) => a.number - b.number);
  return `${JSON.stringify(parseOpenSnapshot({ ...snapshot, pulls }), null, 2)}\n`;
}

/** The page of pull request `number` of the repository `url` names. */
export function pullUrl({ url }: Pick<OpenSnapshot, "url">, number: number): string {
  return `${url}/pull/${String(number)}`;
}
