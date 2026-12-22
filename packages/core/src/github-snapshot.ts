import { z } from "zod";
import { isIsoDate } from "./correction.ts";
import { AUTHOR_KINDS } from "./github-actor.ts";

/** The `schema` version of the snapshot `aletha metrics fetch` writes. */
export const GITHUB_SNAPSHOT_SCHEMA = 1;

/** Where `metrics fetch` writes the snapshot by default, from the repository root; git-ignored. */
export const GITHUB_SNAPSHOT_PATH = ".aletha/.cache/metrics/github.json";

/** `<owner>/<name>` as GitHub allows them; a name of dots only (`.`, `..`) would change the path. */
export const REPO_NAME = /^[A-Za-z0-9-]+\/(?!\.+$)[A-Za-z0-9._-]+$/;

/** An ISO 8601 instant in UTC, as GitHub writes them (`2026-11-23T11:10:44Z`). */
export const timestamp = z.iso.datetime();

/** A full commit SHA. */
export const commitSha = z
  .string()
  .regex(/^[0-9a-f]{40}$/, "must be a commit SHA of 40 lowercase hex digits");

/**
 * What an approval rests on: `evidence` when the reviewer looked at the proofs instead of the diff
 * (`EVIDENCE_REVIEW_MARKER`), else `diff`.
 */
const APPROVAL_KINDS = ["evidence", "diff"] as const;

/** One approval by a person who is not the pull request's author; never who or what they wrote. */
const approvalSchema = z.strictObject({
  state: z.literal("APPROVED"),
  submittedAt: timestamp,
  kind: z.enum(APPROVAL_KINDS),
  // Optional: absent from a snapshot written before both were fetched (#1259).
  /** Whether the reviewer can push to the repository, when the snapshot was fetched. */
  mayWrite: z.boolean().optional(),
  /** Whether it was given on the commit that was merged and not on an older head. */
  onMergedHead: z.boolean().optional(),
});

/** Who merged a pull request, as a kind, and the human approvals it got, oldest first. */
const pullReviewSchema = z.strictObject({
  mergedBy: z.enum(AUTHOR_KINDS),
  approvals: z.array(approvalSchema),
});

const pullSchema = z.strictObject({
  number: z.number().int().positive(),
  headRefName: z.string().min(1),
  headSha: commitSha,
  createdAt: timestamp,
  mergedAt: timestamp,
  mergeCommit: commitSha.nullable(),
  firstCommitAt: timestamp.nullable(),
  // Optional: absent from a snapshot written before reviews were fetched.
  review: pullReviewSchema.optional(),
});

/** A job of an attempt: when it started and when it completed, both set (a finished run). */
const jobSchema = z.strictObject({
  name: z.string().min(1),
  startedAt: timestamp,
  completedAt: timestamp,
});

/**
 * `jobs` is optional, so snapshots written before job data was fetched still parse under schema 1;
 * a run has it on every attempt or on none (`runSchema`).
 */
const attemptSchema = z.strictObject({
  attempt: z.number().int().positive(),
  conclusion: z.string().min(1).nullable(),
  startedAt: timestamp.nullable(),
  jobs: z.array(jobSchema).optional(),
});

const runSchema = z.strictObject({
  id: z.number().int().positive(),
  workflow: z.string().min(1),
  event: z.string().min(1),
  headSha: commitSha,
  headBranch: z.string().min(1).nullable(),
  createdAt: timestamp,
  attempts: z
    .array(attemptSchema)
    .min(1)
    .refine(
      (attempts) => attempts.every((attempt, index) => attempt.attempt === index + 1),
      "must hold attempts 1 to n, in order",
    )
    .refine(
      (attempts) => new Set(attempts.map(({ jobs }) => jobs === undefined)).size === 1,
      "must have jobs on every attempt or on none",
    )
    .refine(
      (attempts) =>
        attempts.every(({ jobs, conclusion }) => jobs === undefined || conclusion !== null),
      "must not have jobs while an attempt is unfinished (conclusion null)",
    ),
});

/** Where GitHub keeps what a branch requires: rulesets, and the older branch protection. */
const PROTECTION_SOURCES = ["ruleset", "branch protection"] as const;

const requiredCheckSchema = z.strictObject({
  /** The check's name; the path of the workflow for a ruleset that requires a workflow. */
  context: z.string().min(1),
  /** The GitHub App that must report it; null when any may, or when GitHub does not say. */
  integrationId: z.number().int().positive().nullable(),
  source: z.enum(PROTECTION_SOURCES),
});

/**
 * The status checks the default branch requires. `unread` names each source GitHub did not let
 * the token read: `checks` empty means "none required" only when `unread` is empty too. `branch`
 * is null when GitHub did not name the default branch; then nothing was read.
 */
const requiredChecksSchema = z
  .strictObject({
    branch: z.string().min(1).nullable(),
    checks: z.array(requiredCheckSchema),
    unread: z.array(z.enum(PROTECTION_SOURCES)),
  })
  .refine(
    ({ branch, checks, unread }) =>
      branch !== null || (checks.length === 0 && unread.length === PROTECTION_SOURCES.length),
    "must name both sources as unread and hold no checks while `branch` is null",
  );

/** True when `key` strictly increases along `items`: each value once, in order. */
function increasing<T>(key: (item: T) => number): (items: readonly T[]) => boolean {
  return (items) => items.every((item, i) => i === 0 || key(items[i - 1] as T) < key(item));
}

const snapshotSchema = z.strictObject({
  schema: z.literal(GITHUB_SNAPSHOT_SCHEMA),
  repo: z.string().regex(REPO_NAME, "must be <owner>/<name>"),
  since: z.string().refine(isIsoDate, "must be a YYYY-MM-DD date"),
  fetchedAt: timestamp,
  // Optional: absent from a snapshot written before it was fetched, or by a fetch stopped earlier.
  requiredChecks: requiredChecksSchema.optional(),
  pulls: z.array(pullSchema).refine(
    increasing((pull: { number: number }) => pull.number),
    "must be sorted by number, each once",
  ),
  runs: z.array(runSchema).refine(
    increasing((run: { id: number }) => run.id),
    "must be sorted by id, each once",
  ),
});

/** A snapshot file of `aletha metrics fetch`: merged PRs and Actions runs of one repository. */
export type GithubSnapshot = z.infer<typeof snapshotSchema>;
/** A merged PR of the snapshot. */
export type SnapshotPull = z.infer<typeof pullSchema>;
/** How a merged PR of the snapshot was reviewed and merged. */
export type PullReview = z.infer<typeof pullReviewSchema>;
/** A workflow run of the snapshot, with every attempt. */
export type SnapshotRun = z.infer<typeof runSchema>;
/** One attempt of a workflow run. */
export type SnapshotAttempt = z.infer<typeof attemptSchema>;
/** One job of an attempt. */
export type SnapshotJob = z.infer<typeof jobSchema>;

/** One status check a branch requires. */
export type RequiredCheck = z.infer<typeof requiredCheckSchema>;
/** What the snapshot holds of the default branch's required checks. */
export type RequiredChecks = z.infer<typeof requiredChecksSchema>;

/** `<dotted.key.path>: <message>` per problem; an unknown key is named with its own path. */
export function issueLines(issues: readonly z.core.$ZodIssue[]): string[] {
  return issues.flatMap((issue) => {
    const at = issue.path.map(String);
    if (issue.code === "unrecognized_keys") {
      return issue.keys.map((key) => `${[...at, key].join(".")}: unknown key`);
    }
    const missing = issue.code === "invalid_type" && issue.message.endsWith("received undefined");
    return [
      `${at.length === 0 ? "(root)" : at.join(".")}: ${missing ? "required" : issue.message}`,
    ];
  });
}

/** Invalid snapshot; `issues` holds one `<dotted.key.path>: <message>` line per problem. */
export class GithubSnapshotError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(issues.join("\n"));
    this.name = "GithubSnapshotError";
    this.issues = issues;
  }
}

/**
 * Validates parsed JSON against the snapshot schema; throws a `GithubSnapshotError` naming each
 * key path. Every reader of the file parses it with this.
 */
export function parseGithubSnapshot(input: unknown): GithubSnapshot {
  const result = snapshotSchema.safeParse(input);
  if (result.success) return result.data;
  throw new GithubSnapshotError(issueLines(result.error.issues));
}

/** A run as collected, before the snapshot sorts and checks it. */
export type CollectedRun = Omit<SnapshotRun, "attempts"> & {
  readonly attempts: readonly SnapshotAttempt[];
};

/** What `metrics fetch` collected: PRs (extra keys are dropped) and runs with all attempts. */
export interface CollectedData {
  readonly repo: string;
  readonly since: string;
  readonly fetchedAt: string;
  readonly requiredChecks?: RequiredChecks | undefined;
  readonly pulls: readonly SnapshotPull[];
  readonly runs: readonly CollectedRun[];
}

/** `a` before `b` by start, then completion, then name: the order jobs are written in. */
function byStart(a: SnapshotJob, b: SnapshotJob): number {
  const order = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
  return (
    order(a.startedAt, b.startedAt) || order(a.completedAt, b.completedAt) || order(a.name, b.name)
  );
}

/** An attempt with its keys in schema order; `jobs` only when it has them, sorted by `byStart`. */
function canonicalAttempt({ attempt, conclusion, startedAt, jobs }: SnapshotAttempt) {
  const ordered = jobs === undefined ? undefined : [...jobs].sort(byStart);
  const keyed = ordered?.map((job) => ({
    name: job.name,
    startedAt: job.startedAt,
    completedAt: job.completedAt,
  }));
  return { attempt, conclusion, startedAt, ...(keyed === undefined ? {} : { jobs: keyed }) };
}

/** `review` with its keys in schema order, approvals by time, then kind. */
function canonicalReview({ mergedBy, approvals }: PullReview): PullReview {
  const keyed = approvals.map(({ state, submittedAt, kind, mayWrite, onMergedHead }) => ({
    state,
    submittedAt,
    kind,
    ...(mayWrite === undefined ? {} : { mayWrite }),
    ...(onMergedHead === undefined ? {} : { onMergedHead }),
  }));
  const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  keyed.sort((a, b) => order(a.submittedAt, b.submittedAt) || order(a.kind, b.kind));
  return { mergedBy, approvals: keyed };
}

/** `required` with its keys in schema order, each check once, by name, then source, then app. */
function canonicalRequired({ branch, checks, unread }: RequiredChecks) {
  const keyed = checks.map(({ context, integrationId, source }) => ({
    context,
    integrationId,
    source,
  }));
  const order = ({ context, integrationId, source }: RequiredCheck) =>
    JSON.stringify([context, source, integrationId]);
  const once = new Map(keyed.map((check) => [order(check), check]));
  return {
    branch,
    checks: [...once].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, check]) => check),
    unread: PROTECTION_SOURCES.filter((source) => unread.includes(source)),
  };
}

/**
 * The snapshot text of `data`: keys in schema order, pulls by number, runs by id, attempts by
 * number, jobs by start, two-space indent, a final newline; equal data gives equal text.
 */
export function serializeGithubSnapshot(data: CollectedData): string {
  const canonical = {
    schema: GITHUB_SNAPSHOT_SCHEMA,
    repo: data.repo,
    since: data.since,
    fetchedAt: data.fetchedAt,
    ...(data.requiredChecks === undefined
      ? {}
      : { requiredChecks: canonicalRequired(data.requiredChecks) }),
    pulls: [...data.pulls]
      .sort((a, b) => a.number - b.number)
      .map((pull) => ({
        number: pull.number,
        headRefName: pull.headRefName,
        headSha: pull.headSha,
        createdAt: pull.createdAt,
        mergedAt: pull.mergedAt,
        mergeCommit: pull.mergeCommit,
        firstCommitAt: pull.firstCommitAt,
        ...(pull.review === undefined ? {} : { review: canonicalReview(pull.review) }),
      })),
    runs: [...data.runs]
      .sort((a, b) => a.id - b.id)
      .map((run) => ({
        id: run.id,
        workflow: run.workflow,
        event: run.event,
        headSha: run.headSha,
        headBranch: run.headBranch,
        createdAt: run.createdAt,
        attempts: [...run.attempts].sort((a, b) => a.attempt - b.attempt).map(canonicalAttempt),
      })),
  };
  return `${JSON.stringify(canonical, null, 2)}\n`;
}

/**
 * The snapshot of `data`: the PRs merged and the runs created from `since` (00:00Z) on, each
 * number or id once (the last one collected wins), checked against the schema. Throws a
 * `GithubSnapshotError` when the data breaks it.
 */
export function buildGithubSnapshot(data: CollectedData): GithubSnapshot {
  const from = Date.parse(`${data.since}T00:00:00Z`);
  const pulls = new Map(
    data.pulls
      .filter((pull) => Date.parse(pull.mergedAt) >= from)
      .map((pull) => [pull.number, pull]),
  );
  const runs = new Map(
    data.runs.filter((run) => Date.parse(run.createdAt) >= from).map((run) => [run.id, run]),
  );
  const text = serializeGithubSnapshot({
    ...data,
    pulls: [...pulls.values()],
    runs: [...runs.values()],
  });
  return parseGithubSnapshot(JSON.parse(text));
}
